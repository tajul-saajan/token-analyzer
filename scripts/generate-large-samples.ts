// Generates the samples that would be tedious (or too big) to write by hand:
//   samples/identifiers-random.txt  – random strings, same lengths as the readable identifiers
//   samples/large/orders.json       – pretty-printed JSON (2-space indent)
//   samples/large/orders.min.json   – the same data minified, to see what whitespace costs
//   samples/large/app.log           – a realistic application log
//
// Everything uses a SEEDED random generator, so every run produces byte-identical files
// and the numbers in the findings document are reproducible.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

// mulberry32: a tiny, well-known 32-bit PRNG. Math.random() cannot be seeded, this can.
// Returns a function that yields floats in [0, 1).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(42);
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const HEX = "0123456789abcdef";
const randomString = (len: number, alphabet = ALNUM) =>
  Array.from({ length: len }, () => pick([...alphabet])).join("");

// ---------- random identifiers ----------
// Same count and same lengths as the readable ones, so any token difference is caused by
// the *content* (no familiar sub-words), not by length.
const readable = readFileSync("samples/identifiers-readable.txt", "utf8").trim().split("\n");
const random = readable.map((id) => randomString(id.length));
writeFileSync("samples/identifiers-random.txt", random.join("\n") + "\n");

// ---------- large JSON ----------
const STATUSES = ["pending", "paid", "shipped", "delivered", "cancelled"] as const;
const CITIES = ["London", "Dhaka", "New York", "Berlin", "Singapore", "Toronto"] as const;
const PRODUCTS = ["Keyboard", "Monitor", "USB-C Cable", "Laptop Stand", "Headphones", "Webcam"] as const;
const uuid = () =>
  [8, 4, 4, 4, 12].map((n) => randomString(n, HEX)).join("-");
const isoDate = () => new Date(Date.UTC(2026, int(0, 11), int(1, 28), int(0, 23), int(0, 59), int(0, 59))).toISOString();

const orders = Array.from({ length: 4000 }, (_, i) => ({
  orderId: uuid(),
  orderNumber: 100000 + i,
  customer: { customerId: uuid(), city: pick(CITIES), loyaltyTier: pick(["bronze", "silver", "gold"]) },
  status: pick(STATUSES),
  createdAt: isoDate(),
  items: Array.from({ length: int(1, 4) }, () => ({
    sku: `SKU-${randomString(6, "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789")}`,
    name: pick(PRODUCTS),
    quantity: int(1, 5),
    unitPrice: Number((rand() * 300 + 5).toFixed(2)),
  })),
}));

mkdirSync("samples/large", { recursive: true });
writeFileSync("samples/large/orders.json", JSON.stringify(orders, null, 2) + "\n");
writeFileSync("samples/large/orders.min.json", JSON.stringify(orders) + "\n");

// ---------- large log ----------
const LEVELS = ["INFO", "INFO", "INFO", "INFO", "DEBUG", "DEBUG", "WARN", "ERROR"] as const; // weighted
const MESSAGES: Record<(typeof LEVELS)[number], readonly string[]> = {
  INFO: ["Order created", "Payment captured", "Shipment dispatched", "Cache refreshed"],
  DEBUG: ["Loaded customer profile", "Computed order total", "Acquired DB connection"],
  WARN: ["Retrying payment gateway call", "Slow query detected"],
  ERROR: ["Payment gateway timeout", "Failed to publish order event"],
};
const SERVICES = ["order-service", "payment-service", "shipping-service"] as const;

const logLines: string[] = [];
let ts = Date.UTC(2026, 11, 1, 8, 0, 0);
for (let i = 0; i < 20000; i++) {
  ts += int(1, 900); // milliseconds between lines
  const level = pick(LEVELS);
  logLines.push(
    `${new Date(ts).toISOString()} ${level.padEnd(5)} [${pick(SERVICES)}] ` +
      `trace_id=${randomString(32, HEX)} ${pick(MESSAGES[level])} ` +
      `order_id=${uuid()} duration_ms=${int(1, level === "WARN" || level === "ERROR" ? 5000 : 250)}`,
  );
}
writeFileSync("samples/large/app.log", logLines.join("\n") + "\n");

console.log("Wrote samples/identifiers-random.txt and samples/large/{orders.json,orders.min.json,app.log}");
