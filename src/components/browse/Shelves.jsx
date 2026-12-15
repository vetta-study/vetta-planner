// Reason shelves above the Browse list (browse-relevance spec §7, P2.1).
// Renders src/lib/browse/shelves.js rows; decides nothing itself. Each row is a
// horizontal strip of small tiles (scrolls sideways at phone width) with the
// reason as its title; "See all" applies the row's own filter to the list
// below, the same filter the list already has. Behind the browseShelves flag.
import { t } from "../../lib/i18n.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { Btn } from "../ui/Btn.jsx";

function shelfTitle(shelf, labelPeriod) {
  switch (shelf.title) {
    case "gap":
      return t("Closes your gap: {label}", { label: shelf.label });
    case "goals":
      return t("Matches your goals");
    case "room":
      return t("Fits {semester} with room", { semester: labelPeriod(shelf.period) });
    case "popular":
      return t("Popular in your track");
    default:
      return "";
  }
}

export function Shelves({ shelves, onAdd, onSeeAll, labelPeriod }) {
  if (!shelves?.length) return null;
  return (
    <div data-testid="browse-shelves" style={{ marginBottom: 16 }}>
      {shelves.map((shelf) => {
        const title = shelfTitle(shelf, labelPeriod);
        return (
          <section key={shelf.id} aria-label={title} style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <h3 style={{ fontSize: 13, fontWeight: 700, color: P.ink, fontFamily: hd, margin: "0 0 6px" }}>
                {title}
              </h3>
              {shelf.filterState && (
                <button
                  type="button"
                  className="card-inline-btn"
                  onClick={() => onSeeAll(shelf)}
                  style={{ fontSize: 12, fontFamily: bd, color: P.cyan, minHeight: 44 }}
                >
                  {t("See all")}
                </button>
              )}
            </div>
            <div
              style={{ display: "flex", gap: 8, overflowX: "auto", scrollSnapType: "x proximity", paddingBottom: 4 }}
            >
              {shelf.courses.map((c) => (
                <div
                  key={c.code}
                  style={{
                    flex: "0 0 200px",
                    scrollSnapAlign: "start",
                    border: `1px solid ${P.border}`,
                    borderRadius: T.rSm,
                    background: P.card,
                    padding: 8,
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: P.ink, fontFamily: hd }}>{c.name}</div>
                    <div className="tum-num" style={{ fontSize: 11, color: P.text2, fontFamily: bd, marginTop: 2 }}>
                      {`${c.code} · ${c.ec} EC`}
                    </div>
                  </div>
                  <Btn
                    small
                    outline
                    onClick={() => onAdd(c, shelf)}
                    style={{ background: P.card, alignSelf: "flex-start" }}
                  >
                    {t("+ Add")}
                  </Btn>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
