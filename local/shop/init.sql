-- Made-up shop. No randomness, so everyone gets the same numbers. Every relation is a real foreign key.

-- Places
CREATE TABLE regions (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE countries (id int PRIMARY KEY, name text NOT NULL, currency text NOT NULL, region_id int NOT NULL REFERENCES regions);
CREATE TABLE cities (id int PRIMARY KEY, name text NOT NULL, population int NOT NULL, country_id int NOT NULL REFERENCES countries);
CREATE TABLE stores (id int PRIMARY KEY, name text NOT NULL, opened_at date NOT NULL, square_meters int NOT NULL, city_id int NOT NULL REFERENCES cities);
CREATE TABLE warehouses (id int PRIMARY KEY, name text NOT NULL, capacity int NOT NULL, city_id int NOT NULL REFERENCES cities);

-- People
CREATE TABLE departments (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE employees (id int PRIMARY KEY, name text NOT NULL, hired_at date NOT NULL, salary numeric(10,2) NOT NULL,
  store_id int NOT NULL REFERENCES stores, department_id int NOT NULL REFERENCES departments, manager_id int REFERENCES employees);
CREATE TABLE loyalty_tiers (id int PRIMARY KEY, name text NOT NULL, discount_percent int NOT NULL);
CREATE TABLE customers (id int PRIMARY KEY, name text NOT NULL, email text NOT NULL, signed_up_at date NOT NULL,
  city_id int NOT NULL REFERENCES cities, loyalty_tier_id int NOT NULL REFERENCES loyalty_tiers);

-- Products
CREATE TABLE suppliers (id int PRIMARY KEY, name text NOT NULL, lead_time_days int NOT NULL, country_id int NOT NULL REFERENCES countries);
CREATE TABLE brands (id int PRIMARY KEY, name text NOT NULL, country_id int NOT NULL REFERENCES countries);
CREATE TABLE categories (id int PRIMARY KEY, name text NOT NULL, parent_id int REFERENCES categories);
CREATE TABLE products (id int PRIMARY KEY, name text NOT NULL, price numeric(10,2) NOT NULL, cost numeric(10,2) NOT NULL, active boolean NOT NULL,
  category_id int NOT NULL REFERENCES categories, brand_id int NOT NULL REFERENCES brands, supplier_id int NOT NULL REFERENCES suppliers);
CREATE TABLE inventory (id int PRIMARY KEY, quantity int NOT NULL, reorder_level int NOT NULL, counted_at date NOT NULL,
  product_id int NOT NULL REFERENCES products, warehouse_id int NOT NULL REFERENCES warehouses, UNIQUE (product_id, warehouse_id));

-- Sales
CREATE TABLE promotions (id int PRIMARY KEY, name text NOT NULL, discount_percent int NOT NULL, category_id int REFERENCES categories);
CREATE TABLE orders (id int PRIMARY KEY, ordered_at timestamp NOT NULL, status text NOT NULL, channel text NOT NULL,
  customer_id int NOT NULL REFERENCES customers, store_id int NOT NULL REFERENCES stores, employee_id int NOT NULL REFERENCES employees,
  promotion_id int REFERENCES promotions);
CREATE TABLE order_items (id int PRIMARY KEY, quantity int NOT NULL, unit_price numeric(10,2) NOT NULL, discount numeric(10,2) NOT NULL,
  order_id int NOT NULL REFERENCES orders, product_id int NOT NULL REFERENCES products);
CREATE TABLE payment_methods (id int PRIMARY KEY, name text NOT NULL, fee_percent numeric(4,2) NOT NULL);
CREATE TABLE payments (id int PRIMARY KEY, paid_at timestamp NOT NULL, amount numeric(12,2) NOT NULL, status text NOT NULL,
  order_id int NOT NULL REFERENCES orders, payment_method_id int NOT NULL REFERENCES payment_methods);

-- After the sale
CREATE TABLE carriers (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE shipments (id int PRIMARY KEY, shipped_at timestamp NOT NULL, delivered_at timestamp, cost numeric(10,2) NOT NULL,
  order_id int NOT NULL REFERENCES orders, warehouse_id int NOT NULL REFERENCES warehouses, carrier_id int NOT NULL REFERENCES carriers);
CREATE TABLE returns (id int PRIMARY KEY, returned_at date NOT NULL, reason text NOT NULL, refund numeric(10,2) NOT NULL,
  order_item_id int NOT NULL REFERENCES order_items, employee_id int NOT NULL REFERENCES employees);
CREATE TABLE reviews (id int PRIMARY KEY, reviewed_at date NOT NULL, rating int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  product_id int NOT NULL REFERENCES products, customer_id int NOT NULL REFERENCES customers);

INSERT INTO regions VALUES (1, 'Europe'), (2, 'North America'), (3, 'Asia Pacific');
INSERT INTO countries VALUES (1, 'Germany', 'EUR', 1), (2, 'France', 'EUR', 1), (3, 'Spain', 'EUR', 1), (4, 'United States', 'USD', 2),
  (5, 'Canada', 'CAD', 2), (6, 'Japan', 'JPY', 3), (7, 'Australia', 'AUD', 3);
INSERT INTO cities SELECT n, name, 200000 + n * 137000 % 3500000, (n - 1) / 3 + 1
  FROM unnest(ARRAY['Berlin','Hamburg','Munich','Paris','Lyon','Nice','Madrid','Seville','Valencia','Chicago','Denver','Austin',
    'Toronto','Montreal','Calgary','Tokyo','Osaka','Sapporo','Sydney','Perth','Hobart']) WITH ORDINALITY AS c(name, n);
INSERT INTO stores SELECT n, c.name || ' Store', date '2015-01-01' + n * 97, 300 + n * 53 % 900, c.id FROM generate_series(1, 21) n JOIN cities c ON c.id = n;
INSERT INTO warehouses SELECT n, c.name || ' Warehouse', 5000 + n * 1700, c.id FROM generate_series(1, 7) n JOIN cities c ON c.id = n * 3;
INSERT INTO departments VALUES (1, 'Sales'), (2, 'Service'), (3, 'Logistics'), (4, 'Management');
-- The first person of each store manages the others there
INSERT INTO employees SELECT n, 'Employee ' || n, date '2018-01-01' + n * 41 % 2400, 32000 + n * 733 % 40000 + CASE WHEN n <= 21 THEN 30000 ELSE 0 END,
  (n - 1) % 21 + 1, CASE WHEN n <= 21 THEN 4 ELSE n % 3 + 1 END, CASE WHEN n > 21 THEN (n - 1) % 21 + 1 END FROM generate_series(1, 168) n;
INSERT INTO loyalty_tiers VALUES (1, 'Basic', 0), (2, 'Silver', 3), (3, 'Gold', 7), (4, 'Platinum', 12);
INSERT INTO customers SELECT n, 'Customer ' || n, 'customer' || n || '@shop.example', date '2022-01-01' + n * 7919 % 1400, n * 31 % 21 + 1,
  CASE WHEN n % 20 = 0 THEN 4 WHEN n % 7 = 0 THEN 3 WHEN n % 3 = 0 THEN 2 ELSE 1 END FROM generate_series(1, 2000) n;
INSERT INTO suppliers SELECT n, 'Supplier ' || n, 3 + n * 5 % 25, n % 7 + 1 FROM generate_series(1, 15) n;
INSERT INTO brands SELECT n, name, n * 3 % 7 + 1 FROM unnest(ARRAY['Alder','Birch','Cedar','Dune','Ember','Fjord','Grove','Harbor','Iris','Juniper']) WITH ORDINALITY AS b(name, n);
INSERT INTO categories VALUES (1, 'Home', NULL), (2, 'Outdoor', NULL), (3, 'Electronics', NULL),
  (4, 'Kitchen', 1), (5, 'Furniture', 1), (6, 'Lighting', 1), (7, 'Camping', 2), (8, 'Cycling', 2), (9, 'Garden', 2), (10, 'Audio', 3), (11, 'Cameras', 3), (12, 'Computers', 3);
INSERT INTO products SELECT n, c.name || ' item ' || n, p.price, round(p.price * (0.45 + n % 5 * 0.05), 2), n % 17 <> 0, c.id, n * 7 % 10 + 1, n * 11 % 15 + 1
  FROM generate_series(1, 240) n JOIN categories c ON c.id = n % 9 + 4 CROSS JOIN LATERAL (SELECT (9 + n * 137 % 490)::numeric(10,2) AS price) p;
INSERT INTO inventory SELECT (p.id - 1) * 7 + w.id, p.id * 37 % 120 * w.id % 200, 20 + p.id % 30, date '2026-12-01' + (p.id + w.id) % 28, p.id, w.id FROM products p CROSS JOIN warehouses w;
INSERT INTO promotions VALUES (1, 'Spring sale', 10, NULL), (2, 'Camping week', 15, 7), (3, 'Audio days', 20, 10), (4, 'Black Friday', 25, NULL), (5, 'New kitchen', 12, 4);
INSERT INTO orders SELECT n, timestamp '2025-01-01' + n * interval '69 minutes', CASE WHEN n % 25 = 0 THEN 'cancelled' WHEN n > 14700 THEN 'open' ELSE 'completed' END,
  (ARRAY['web','store','app'])[n % 3 + 1], n * 7919 % 2000 + 1, s.id, s.id + 21 * (n % 7 + 1), CASE WHEN n % 4 = 0 THEN n / 4 % 5 + 1 END
  FROM generate_series(1, 15000) n CROSS JOIN LATERAL (SELECT n * 13 % 21 + 1 AS id) s;
INSERT INTO order_items SELECT row_number() OVER (ORDER BY o.id, i), (o.id + i) % 4 + 1, p.price, round(p.price * ((o.id + i) % 4 + 1) * coalesce(pr.discount_percent, 0) / 100, 2), o.id, p.id
  FROM orders o CROSS JOIN LATERAL generate_series(1, o.id % 4 + 1) i JOIN products p ON p.id = (o.id * 17 + i * 53) % 240 + 1 LEFT JOIN promotions pr ON pr.id = o.promotion_id;
INSERT INTO payment_methods VALUES (1, 'Card', 1.80), (2, 'PayPal', 2.90), (3, 'Bank transfer', 0.30), (4, 'Gift card', 0);
-- Every sixth order is paid in two parts
INSERT INTO payments SELECT row_number() OVER (ORDER BY o.id, part), o.ordered_at + part * interval '5 minutes', round(t.total / t.parts, 2),
  CASE WHEN o.status = 'cancelled' THEN 'refunded' ELSE 'paid' END, o.id, (o.id + part) % 4 + 1
  FROM orders o JOIN (SELECT order_id, sum(quantity * unit_price - discount) AS total, CASE WHEN order_id % 6 = 0 THEN 2 ELSE 1 END AS parts FROM order_items GROUP BY 1) t ON t.order_id = o.id
  CROSS JOIN LATERAL generate_series(1, t.parts) part;
INSERT INTO carriers VALUES (1, 'FastShip'), (2, 'GreenPost'), (3, 'SkyCargo');
INSERT INTO shipments SELECT row_number() OVER (ORDER BY id), ordered_at + interval '1 day', CASE WHEN status = 'completed' THEN ordered_at + (2 + id % 6) * interval '1 day' END,
  4 + id % 17, id, id % 7 + 1, id % 3 + 1 FROM orders WHERE status <> 'cancelled' AND channel <> 'store';
INSERT INTO returns SELECT row_number() OVER (ORDER BY i.id), (o.ordered_at + interval '12 days')::date, (ARRAY['damaged','wrong size','not as described','changed mind'])[i.id % 4 + 1],
  i.quantity * i.unit_price - i.discount, i.id, o.employee_id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id % 14 = 0 AND o.status = 'completed';
INSERT INTO reviews SELECT n, date '2025-01-10' + n % 700, CASE WHEN n % 11 = 0 THEN 1 WHEN n % 7 = 0 THEN 2 WHEN n % 5 = 0 THEN 3 WHEN n % 2 = 0 THEN 4 ELSE 5 END, n * 19 % 240 + 1, n * 101 % 2000 + 1
  FROM generate_series(1, 4000) n;

-- Postgres does not index foreign keys by itself
CREATE INDEX ON orders (customer_id); CREATE INDEX ON orders (store_id); CREATE INDEX ON order_items (order_id); CREATE INDEX ON order_items (product_id);
CREATE INDEX ON payments (order_id); CREATE INDEX ON shipments (order_id); CREATE INDEX ON returns (order_item_id); CREATE INDEX ON reviews (product_id);
ANALYZE;
