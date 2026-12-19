import { Database } from "bun:sqlite";

const app = new Database("data/dispatch.db");
const testRide = "ride-test-1";
const testRiderPhone = "+254700000999";

app.query("DELETE FROM ride_payments WHERE ride_id = ?").run(testRide);
app.query("DELETE FROM ride_events WHERE ride_id = ?").run(testRide);
app.query("DELETE FROM rides WHERE id = ?").run(testRide);
app.query("DELETE FROM riders WHERE phone = ?").run(testRiderPhone);
console.log("Application test data removed.");
app.close();

const qflow = new Database("data/qflow-runs.db");
const tables = qflow
  .query("SELECT name FROM sqlite_master WHERE type = 'table'")
  .all() as Array<{ name: string }>;
for (const { name } of tables) {
  if (!name.startsWith("qflow_")) continue;
  const columns = qflow.query(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "run_id")) continue;
  qflow.query(`DELETE FROM ${name} WHERE run_id LIKE 'ride:%' OR run_id LIKE 'payout:%' OR run_id LIKE 'kyc:d018ac7a%'`).run();
}
console.log("qflow test runs removed.");
qflow.close();
