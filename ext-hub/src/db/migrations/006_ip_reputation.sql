-- Optional IP reputation of proxy exit IPs (proxycheck.io), cached per IP.
CREATE TABLE IF NOT EXISTS ip_reputation (
    ip TEXT PRIMARY KEY,
    data_json TEXT NOT NULL,
    t INTEGER NOT NULL
);
