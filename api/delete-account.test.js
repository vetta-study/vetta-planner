import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/delete-account.js ─────────────────────────────────
// GDPR account erasure. Focus: auth is required (401 without a session), and
// the DB deletes are scoped to the AUTHED user only (events + user row keyed by
// the resolved local user.id), plus the Clerk-deletion best-effort path.

let selectQueue = [];
let deleteWhereArgs = [];

// Select chain: does NOT record where() (the user-lookup filter is not under test).
function selectChain(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    limit: () => obj,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

// Delete chain: records the where() filter so tests can assert user-scoping.
// where() returns the builder, not a promise — the handler no longer awaits
// each delete, it hands both builders to db.batch() unawaited.
function deleteChain() {
  const obj = {
    where: (a) => {
      deleteWhereArgs.push(a);
      return obj;
    },
  };
  return obj;
}

const mockDb = {
  select: vi.fn(() => selectChain(selectQueue.shift())),
  delete: vi.fn(() => deleteChain()),
  // neon-http has no interactive db.transaction(); the handler wraps both
  // deletes in one db.batch() so a FK failure rolls the events delete back.
  batch: vi.fn(async (queries) => queries.map(() => ({ rows: [] }))),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    users: { clerkId: "users.clerkId", id: "users.id" },
    events: { userId: "events.userId" },
  },
}));

vi.mock("drizzle-orm", () => ({ eq: (a, b) => ({ eq: [a, b] }) }));

const mockDeleteUser = vi.fn();
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({ users: { deleteUser: (...a) => mockDeleteUser(...a) } }),
}));

const mockHandleCors = vi.fn(() => false);
const mockVerifySession = vi.fn();
const mockResolveUser = vi.fn(() => (selectQueue.shift() || [])[0] || null);
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
  verifyClerkSession: (...a) => mockVerifySession(...a),
  // The handler resolves its user through auth.js rather than a bare clerk_id
  // select, so a user who has not yet been re-linked after a Clerk instance
  // migration still resolves. Draining `selectQueue` keeps every existing
  // fixture below meaning exactly what it did when the lookup was inline.
  resolveUserByClerkId: (...a) => mockResolveUser(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./delete-account.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

const cols = () => deleteWhereArgs.map((w) => w?.eq?.[0]);
const vals = () => deleteWhereArgs.map((w) => w?.eq?.[1]);

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  deleteWhereArgs = [];
  mockHandleCors.mockReturnValue(false);
  process.env.CLERK_SECRET_KEY = "sk_test_x";
  mockDeleteUser.mockResolvedValue(undefined);
});

it("401s an unauthenticated request without touching the db", async () => {
  mockVerifySession.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ method: "DELETE" }, res);
  expect(res.statusCode).toBe(401);
  expect(res.body).toEqual({ error: "Unauthorized" });
  expect(mockDb.select).not.toHaveBeenCalled();
  expect(mockDb.delete).not.toHaveBeenCalled();
});

it("batches events + user row deletes scoped to the authed user, then the Clerk account", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  selectQueue = [[{ id: "user-9", clerkId: "clerk_123" }]];
  const res = makeRes();
  await handler({ method: "DELETE" }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ ok: true });
  // One batch = one Neon HTTP transaction; both statements or neither.
  expect(mockDb.batch).toHaveBeenCalledTimes(1);
  expect(mockDb.batch.mock.calls[0][0]).toHaveLength(2);
  // Both deletes filter on the resolved local user id, nothing broader, and
  // events come first — events.user_id is ON DELETE SET NULL, so deleting the
  // user row first would orphan them instead of erasing them.
  expect(cols()).toEqual(["events.userId", "users.id"]);
  expect(vals()).toEqual(["user-9", "user-9"]);
  expect(mockDeleteUser).toHaveBeenCalledWith("clerk_123");
});

it("still succeeds (and skips deletes) when no local user row exists", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_ghost" });
  selectQueue = [[]];
  const res = makeRes();
  await handler({ method: "DELETE" }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(mockDb.delete).not.toHaveBeenCalled();
  expect(mockDb.batch).not.toHaveBeenCalled();
  // Clerk deletion still attempted for the orphaned Clerk account.
  expect(mockDeleteUser).toHaveBeenCalledWith("clerk_ghost");
});

it("swallows a Clerk deletion failure once the DB data is gone", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  selectQueue = [[{ id: "user-9", clerkId: "clerk_123" }]];
  mockDeleteUser.mockRejectedValueOnce(new Error("clerk down"));
  const res = makeRes();
  await handler({ method: "DELETE" }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ ok: true });
});

// Regression: the users DELETE could fail with a FK 23503 (submissions.
// reviewer_id was ON DELETE NO ACTION) AFTER the events DELETE had already
// committed — the caller saw a 500, the account survived, and its history was
// destroyed. Both statements now ride one db.batch(), so a rollback leaves the
// DB untouched, and Clerk is never touched so the user can simply retry.
it("500s without touching Clerk when the delete batch rolls back", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  selectQueue = [[{ id: "user-9", clerkId: "clerk_123" }]];
  const fkErr = new Error('update or delete on table "users" violates foreign key constraint');
  fkErr.code = "23503";
  mockDb.batch.mockRejectedValueOnce(fkErr);
  const res = makeRes();
  await handler({ method: "DELETE" }, res);
  expect(res.statusCode).toBe(500);
  expect(res.body).toEqual({ error: "Internal server error" });
  expect(mockDeleteUser).not.toHaveBeenCalled();
});
