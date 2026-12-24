// Кожна сторінка панелі, яку бачить власниця компанії: списки, картки, форми створення й зміни.
const RESOURCES = {
  tools: "lecs",
  "tool-assignments": "lcs",
  "tool-transfers": "l",
  "overdue-report": "l",
  "tool-valuations": "l",
  vehicles: "lecs",
  "vehicle-assignments": "lc",
  "vehicle-transfers": "l",
  "vehicle-couplings": "l",
  "vehicle-maintenance": "lec",
  "vehicle-documents": "lec",
  "fuel-logs": "l",
  users: "lec",
  locations: "lec",
  "tool-photos": "lc",
  "photo-sessions": "l",
  "photos-for-detection": "l",
  "detected-tools": "l",
  brands: "lec",
  models: "lec",
  "tool-types": "lec",
  "tool-statuses": "l",
  "location-types": "lec",
  "vehicle-brands": "lec",
  "vehicle-models": "lec",
  "vehicle-categories": "lec",
  "vehicle-statuses": "l",
  "vehicle-document-types": "lec",
};
const PAGES = (
  "/ /profile /fleet-search /sync-problems /import /modules /company /dictionaries /requests /edit-policy " +
  "/damage-reports /photo-checks /contours /developer-access /work-time /work-reports /rentals"
).split(" ");

export const routes = (data) =>
  PAGES.concat(
    Object.entries(RESOURCES).flatMap(([name, kinds]) => {
      const row = data[name]?.find((r) => !r.isSystem) ?? data[name]?.[0];
      return [
        `/${name}`,
        ...(kinds.includes("c") ? [`/${name}/create`] : []),
        ...(kinds.includes("e") && row ? [`/${name}/${row.id}`] : []),
        ...(kinds.includes("s") && row ? [`/${name}/${row.id}/show`] : []),
      ];
    }),
  );
