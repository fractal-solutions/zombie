const url = process.env.DISPATCH_URL ?? "http://localhost:3000";
const socket = new WebSocket(url.replace(/^http/, "ws") + "/ws");

let snapshots = 0;
const timeout = setTimeout(() => {
  console.error("Timed out waiting for live snapshots.");
  process.exit(1);
}, 10_000);

socket.onmessage = async (event) => {
  const message = JSON.parse(String(event.data));
  if (message.type !== "bootstrap") return;
  snapshots += 1;
  console.log(`Snapshot ${snapshots}: ${message.data.riders.length} riders, ${message.data.zones.length} zones`);

  if (snapshots === 1) {
    const created = await fetch(`${url}/api/zones`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Live check",
        color: "#22c55e",
        polygon: [[36.79, -1.31], [36.80, -1.31], [36.80, -1.30], [36.79, -1.31]],
        pricing: { baseFare: 70, perKm: 30, minFare: 100, multiplier: 1 },
      }),
    }).then((response) => response.json());
    await fetch(`${url}/api/zones/${created.zone.id}`, { method: "DELETE" });
  } else {
    clearTimeout(timeout);
    socket.close();
    console.log("Live WebSocket updates verified.");
  }
};
