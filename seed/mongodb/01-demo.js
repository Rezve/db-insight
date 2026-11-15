// Demo data for exercising db-insight against MongoDB.
//
// Run by the mongo image on first start, with `db` already pointing at the
// database named in MONGO_INITDB_DATABASE ("demo"). Mirrors the PostgreSQL and
// MySQL seeds where the concepts carry over, and adds the things only a
// document database has: nested documents, arrays, mixed-type and sparse
// fields, and collection names that are not plain identifiers.

const customers = [];
const countries = ["US", "GB", "DE", "BD", "JP"];
for (let i = 1; i <= 60; i++) {
  const customer = {
    _id: new ObjectId(),
    name: `Customer ${i}`,
    email: `customer${i}@example.com`,
    country: countries[i % countries.length],
    createdAt: new Date(Date.UTC(2024, i % 12, (i % 27) + 1)),
    address: { city: `City ${i % 9}`, postcode: String(10000 + i) },
    tags: i % 3 === 0 ? ["vip", "newsletter"] : ["newsletter"],
  };
  // A sparse field: present on only some documents.
  if (i % 5 === 0) customer.referredBy = `customer${i - 1}@example.com`;
  // A field whose type varies between documents.
  customer.loyaltyPoints = i % 4 === 0 ? String(i * 10) : i * 10;
  customers.push(customer);
}
db.customers.insertMany(customers);

const products = [];
for (let i = 1; i <= 40; i++) {
  products.push({
    _id: new ObjectId(),
    sku: `SKU-${String(i).padStart(4, "0")}`,
    name: `Product ${i}`,
    unitPrice: NumberDecimal((5 + i * 1.25).toFixed(2)),
    stock: NumberInt(i * 3),
    discontinued: i % 10 === 0,
    dimensions: { widthCm: 10 + i, heightCm: 5 + (i % 7), weightKg: 0.5 + i / 10 },
  });
}
db.products.insertMany(products);

// More than 1,000 documents, so the editor's row cap and the sampled schema
// both have something to truncate.
const statuses = ["pending", "paid", "shipped", "cancelled"];
const orders = [];
for (let i = 1; i <= 2500; i++) {
  const customer = customers[i % customers.length];
  const items = [];
  for (let j = 0; j <= i % 3; j++) {
    const product = products[(i + j) % products.length];
    items.push({ productId: product._id, sku: product.sku, quantity: NumberInt(1 + (j % 4)), price: product.unitPrice });
  }
  orders.push({
    customerId: customer._id,
    status: statuses[i % statuses.length],
    orderedAt: new Date(Date.UTC(2024, i % 12, (i % 27) + 1, i % 24)),
    total: NumberDecimal((20 + (i % 500) * 1.5).toFixed(2)),
    items,
    shipping: i % 4 === 2 ? { carrier: "DHL", trackingNo: `TRK${100000 + i}` } : null,
    bigCounter: NumberLong(String(9007199254740000 + i)),
  });
}
db.orders.insertMany(orders);

// A collection whose name contains a dot, and one that is not an identifier.
const events = [];
for (let i = 1; i <= 200; i++) {
  events.push({
    at: new Date(Date.UTC(2025, 0, 1 + (i % 28), i % 24)),
    actor: customers[i % customers.length].email,
    action: ["login", "logout", "update-profile"][i % 3],
    details: { ip: `10.0.${i % 255}.${(i * 7) % 255}`, ok: i % 11 !== 0 },
    expiresAt: new Date(Date.UTC(2030, 0, 1)),
  });
}
db.getCollection("audit.events").insertMany(events);
db.getCollection("page-views").insertMany(
  Array.from({ length: 50 }, (_, i) => ({ path: `/page/${i % 8}`, views: NumberInt(i * 13), day: i % 31 }))
);

// Indexes of each kind the Indexes tab renders.
db.customers.createIndex({ email: 1 }, { unique: true, name: "ux_customers_email" });
db.customers.createIndex({ country: 1, createdAt: -1 }, { name: "ix_customers_country_created" });
db.customers.createIndex({ referredBy: 1 }, { sparse: true, name: "ix_customers_referred_sparse" });
db.products.createIndex({ sku: 1 }, { unique: true, name: "ux_products_sku" });
db.products.createIndex(
  { name: 1 },
  { name: "ix_products_active", partialFilterExpression: { discontinued: false } }
);
db.products.createIndex({ name: "text" }, { name: "tx_products_name" });
db.orders.createIndex({ customerId: 1, orderedAt: -1 }, { name: "ix_orders_customer_date" });
db.orders.createIndex({ status: 1 }, { name: "ix_orders_status" });
db.orders.createIndex({ "items.sku": 1 }, { name: "ix_orders_item_sku" });
db.getCollection("audit.events").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "ttl_audit_expiry" });

// The counterpart of the SQL seeds' v_customer_totals view.
db.createView("v_customer_totals", "orders", [
  { $match: { status: { $ne: "cancelled" } } },
  { $group: { _id: "$customerId", orderCount: { $sum: 1 }, lifetimeValue: { $sum: "$total" } } },
  { $lookup: { from: "customers", localField: "_id", foreignField: "_id", as: "customer" } },
  { $unwind: "$customer" },
  { $project: { _id: 0, customerId: "$_id", name: "$customer.name", orderCount: 1, lifetimeValue: 1 } },
]);
