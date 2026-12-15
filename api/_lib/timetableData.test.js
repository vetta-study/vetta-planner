import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCacheGet = vi.fn();
const mockCacheSet = vi.fn();
const mockCacheDel = vi.fn();
vi.mock("./cache.js", () => ({
  cacheGet: (...a) => mockCacheGet(...a),
  cacheSet: (...a) => mockCacheSet(...a),
  cacheDel: (...a) => mockCacheDel(...a),
}));
vi.mock("../../db/client.js", () => ({
  schema: {
    timetableTerms: { tenantId: "t.tenantId", status: "t.status" },
    timetableSessions: { tenantId: "s.tenantId", termId: "s.termId" },
    timetableExams: { tenantId: "e.tenantId", termId: "e.termId" },
    campusRooms: { tenantId: "cr.tenantId", code: "cr.code" },
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
}));

import {
  bustTimetableCache,
  examOut,
  loadPublishedTimetable,
  roomInfoEnabled,
  sessionOut,
  timetableEnabled,
  timetableSlotsPerYear,
} from "./timetableData.js";

function dbReturning(...results) {
  const whereArgs = [];
  const db = {
    whereArgs,
    select: vi.fn(() => {
      const value = results.shift();
      const c = {
        from: () => c,
        where: (w) => {
          whereArgs.push(w);
          return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
        },
      };
      return c;
    }),
  };
  return db;
}

beforeEach(() => vi.clearAllMocks());

describe("flags", () => {
  it("needs both the flag and a valid slotsPerYear", () => {
    expect(
      timetableEnabled({ featureFlags: { timetable: true }, rulesConfig: { timetable: { slotsPerYear: 2 } } })
    ).toBe(true);
    expect(timetableEnabled({ featureFlags: { timetable: true }, rulesConfig: {} })).toBe(false);
    expect(timetableEnabled({ featureFlags: {}, rulesConfig: { timetable: { slotsPerYear: 2 } } })).toBe(false);
    expect(timetableSlotsPerYear({ rulesConfig: { timetable: { slotsPerYear: 0 } } })).toBeNull();
  });
});

describe("loadPublishedTimetable", () => {
  it("returns the cached value without touching the DB", async () => {
    mockCacheGet.mockResolvedValue({ terms: [], sessions: [], exams: [] });
    const db = dbReturning();
    await loadPublishedTimetable(db, 3);
    expect(mockCacheGet).toHaveBeenCalledWith("timetable:tenant:3");
    expect(db.select).not.toHaveBeenCalled();
  });
  it("scopes every query by tenant and caches for 300s", async () => {
    mockCacheGet.mockResolvedValue(null);
    const term = {
      id: 7,
      tenantId: 3,
      label: "WiSe",
      academicYear: 2026,
      catalogueSlot: 1,
      lectureStart: "2026-10-12",
      lectureEnd: "2027-02-05",
      holidays: [],
      timezone: "Europe/Berlin",
      status: "published",
    };
    const db = dbReturning([term], [], []);
    const out = await loadPublishedTimetable(db, 3);
    expect(out.terms[0]).toEqual({
      id: 7,
      label: "WiSe",
      academicYear: 2026,
      catalogueSlot: 1,
      lectureStart: "2026-10-12",
      lectureEnd: "2027-02-05",
      holidays: [],
      timezone: "Europe/Berlin",
      status: "published",
    });
    for (const w of db.whereArgs) expect(JSON.stringify(w)).toContain('"eq":["');
    expect(JSON.stringify(db.whereArgs)).toContain("t.tenantId");
    expect(JSON.stringify(db.whereArgs)).toContain("s.tenantId");
    expect(JSON.stringify(db.whereArgs)).toContain("e.tenantId");
    expect(mockCacheSet).toHaveBeenCalledWith("timetable:tenant:3", out, 300);
  });
  it("adds roomInfo to a session whose room has a campus_rooms row (tenant-scoped), and only then", async () => {
    mockCacheGet.mockResolvedValue(null);
    const term = {
      id: 7,
      tenantId: 3,
      label: "WiSe",
      academicYear: 2026,
      catalogueSlot: 1,
      holidays: [],
      status: "published",
    };
    const base = {
      termId: 7,
      tenantId: 3,
      courseCode: "MW1420",
      kind: "lecture",
      weekday: 1,
      startMin: 600,
      endMin: 690,
    };
    const sessions = [
      { ...base, id: 1, room: "5606.eg.011@5606" },
      { ...base, id: 2, room: "MW 0001" },
      { ...base, id: 3, room: "0101.01.100" },
    ];
    const rooms = [
      {
        code: "5606.EG.011",
        name: "Hörsaal",
        buildingName: "MW Gebäude",
        navUrl: "https://nav.tum.de/room/5606.EG.011",
        attribution: "NavigaTUM contributors, ODbL 1.0",
        lat: "48.266251",
      },
    ];
    const db = dbReturning([term], sessions, [], rooms);
    const out = await loadPublishedTimetable(db, 3, { roomInfo: true });
    expect(out.sessions[0].roomInfo).toEqual({
      code: "5606.EG.011",
      name: "Hörsaal",
      buildingName: "MW Gebäude",
      navUrl: "https://nav.tum.de/room/5606.EG.011",
      attribution: "NavigaTUM contributors, ODbL 1.0",
    });
    expect(out.sessions[1]).not.toHaveProperty("roomInfo");
    expect(out.sessions[2]).not.toHaveProperty("roomInfo");
    expect(JSON.stringify(db.whereArgs.at(-1))).toContain("cr.tenantId");
    expect(JSON.stringify(db.whereArgs.at(-1))).toContain('"inArray":["cr.code",["5606.EG.011","0101.01.100"]]');
  });
  describe("room lookup is optional and never takes the timetable down", () => {
    const term = {
      id: 7,
      tenantId: 3,
      label: "WiSe",
      academicYear: 2026,
      catalogueSlot: 1,
      holidays: [],
      status: "published",
    };
    const base = {
      termId: 7,
      tenantId: 3,
      courseCode: "MW1420",
      kind: "lecture",
      weekday: 1,
      startMin: 600,
      endMin: 690,
    };
    const session = { ...base, id: 1, room: "5606.EG.011" };
    const exam = { ...base, id: 9, date: "2027-02-15", room: "5606.EG.012", label: null };
    const row = (code) => ({
      code,
      name: `n ${code}`,
      buildingName: "MW",
      navUrl: `https://nav.tum.de/room/${code}`,
      attribution: "NavigaTUM contributors, ODbL 1.0",
    });

    it("does not query campus_rooms unless the lookup is on (tenant flag integrations)", async () => {
      mockCacheGet.mockResolvedValue(null);
      const db = dbReturning([term], [session], [exam]);
      const out = await loadPublishedTimetable(db, 3);
      expect(db.select).toHaveBeenCalledTimes(3);
      expect(out.sessions[0]).not.toHaveProperty("roomInfo");
      expect(roomInfoEnabled({ featureFlags: { integrations: true } })).toBe(true);
      expect(roomInfoEnabled({ featureFlags: { integrations: "yes" } })).toBe(false);
      expect(roomInfoEnabled({ featureFlags: {} })).toBe(false);
      expect(roomInfoEnabled(null)).toBe(false);
    });

    it("selects only what a student is shown, not the whole room row", async () => {
      mockCacheGet.mockResolvedValue(null);
      const db = dbReturning([term], [session], [], []);
      await loadPublishedTimetable(db, 3, { roomInfo: true });
      expect(Object.keys(db.select.mock.calls.at(-1)[0]).sort()).toEqual(
        ["attribution", "buildingName", "code", "name", "navUrl"].sort()
      );
    });

    it("a failing campus_rooms query yields the timetable without roomInfo, and logs once", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockCacheGet.mockResolvedValue(null);
      const boom = new Error('relation "campus_rooms" does not exist');
      const out = await loadPublishedTimetable(dbReturning([term], [session], [], boom), 3, { roomInfo: true });
      expect(out.sessions).toHaveLength(1);
      expect(out.sessions[0]).not.toHaveProperty("roomInfo");
      await loadPublishedTimetable(dbReturning([term], [session], [], boom), 3, { roomInfo: true });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(mockCacheSet).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });

    it("enriches exam rooms too, from the same single lookup", async () => {
      mockCacheGet.mockResolvedValue(null);
      const db = dbReturning([term], [session], [exam], [row("5606.EG.011"), row("5606.EG.012")]);
      const out = await loadPublishedTimetable(db, 3, { roomInfo: true });
      expect(out.exams[0].roomInfo).toEqual({ ...row("5606.EG.012") });
      expect(out.sessions[0].roomInfo.code).toBe("5606.EG.011");
      expect(JSON.stringify(db.whereArgs.at(-1))).toContain('"inArray":["cr.code",["5606.EG.011","5606.EG.012"]]');
      expect(db.select).toHaveBeenCalledTimes(4);
    });

    it("a stub row (code and licence only) is not shown as a looked-up room", async () => {
      mockCacheGet.mockResolvedValue(null);
      const stub = { code: "5606.EG.011", attribution: "NavigaTUM contributors, ODbL 1.0" };
      const out = await loadPublishedTimetable(dbReturning([term], [session], [], [stub]), 3, { roomInfo: true });
      expect(out.sessions[0]).not.toHaveProperty("roomInfo");
    });

    it("examOut is unchanged without rooms", () => {
      expect(examOut(exam)).not.toHaveProperty("roomInfo");
    });
  });
  describe("the cache holds the base timetable only; roomInfo is attached after the read", () => {
    const term = { id: 7, tenantId: 3, label: "WiSe", academicYear: 2026, catalogueSlot: 1, status: "published" };
    const session = {
      id: 1,
      termId: 7,
      tenantId: 3,
      courseCode: "MW1420",
      kind: "lecture",
      weekday: 1,
      startMin: 600,
      endMin: 690,
      room: "5606.EG.011",
    };
    const roomRow = {
      code: "5606.EG.011",
      name: "Hörsaal",
      buildingName: "MW",
      navUrl: "https://nav.tum.de/room/5606.EG.011",
      attribution: "NavigaTUM contributors, ODbL 1.0",
    };
    // A real round trip: Redis hands back a copy of what was stored.
    const useRoundTripCache = () => {
      const store = new Map();
      mockCacheGet.mockImplementation(async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null));
      mockCacheSet.mockImplementation(async (k, v) => void store.set(k, JSON.stringify(v)));
    };

    it("a no-roomInfo read first, then a roomInfo read, gets roomInfo", async () => {
      useRoundTripCache();
      const plain = await loadPublishedTimetable(dbReturning([term], [session], []), 3);
      expect(plain.sessions[0]).not.toHaveProperty("roomInfo");
      const db = dbReturning([roomRow]);
      const withRooms = await loadPublishedTimetable(db, 3, { roomInfo: true });
      expect(withRooms.sessions[0].roomInfo).toMatchObject({ code: "5606.EG.011", name: "Hörsaal" });
      expect(JSON.stringify(db.whereArgs.at(-1))).toContain("cr.tenantId");
    });

    it("a roomInfo read first, then a no-roomInfo read, gets none (and the cache never held it)", async () => {
      useRoundTripCache();
      const withRooms = await loadPublishedTimetable(dbReturning([term], [session], [], [roomRow]), 3, {
        roomInfo: true,
      });
      expect(withRooms.sessions[0]).toHaveProperty("roomInfo");
      expect(JSON.stringify(mockCacheSet.mock.calls[0][1])).not.toContain("roomInfo");
      const db = dbReturning();
      const plain = await loadPublishedTimetable(db, 3);
      expect(plain.sessions[0]).not.toHaveProperty("roomInfo");
      expect(db.select).not.toHaveBeenCalled();
    });

    it("does not mutate the object the cache returned", async () => {
      const cached = { terms: [], sessions: [{ id: 1, room: "5606.EG.011" }], exams: [] };
      mockCacheGet.mockResolvedValue(cached);
      const out = await loadPublishedTimetable(dbReturning([roomRow]), 3, { roomInfo: true });
      expect(out.sessions[0].roomInfo.code).toBe("5606.EG.011");
      expect(cached.sessions[0]).not.toHaveProperty("roomInfo");
    });
  });
  it("sessionOut is unchanged without rooms, also when used as an array.map callback", () => {
    const s = {
      id: 1,
      termId: 7,
      courseCode: "A",
      kind: "lecture",
      weekday: 1,
      startMin: 1,
      endMin: 2,
      room: "5606.EG.011",
    };
    expect(sessionOut(s)).not.toHaveProperty("roomInfo");
    expect([s, s].map(sessionOut).every((o) => !("roomInfo" in o))).toBe(true);
  });
  it("busts the tenant key", async () => {
    await bustTimetableCache(3);
    expect(mockCacheDel).toHaveBeenCalledWith("timetable:tenant:3");
  });
});
