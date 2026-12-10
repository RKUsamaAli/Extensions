-- One proxy can be given to several users: the owner plus everyone it is shared with.
-- They all see it (panel + extension) and their checks count for its score.
CREATE TABLE proxy_shares (
    proxy_id    TEXT NOT NULL REFERENCES proxies(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    created_by  TEXT,
    PRIMARY KEY (proxy_id, user_id)
);
CREATE INDEX idx_proxy_shares_user ON proxy_shares(user_id);
