-- Webshare usage: the admin's API key ('org') and users' own keys, encrypted.
-- Only usage statistics are ever read with them.
CREATE TABLE webshare_tokens (
    owner       TEXT PRIMARY KEY,           -- 'org' = the admin's key, else a user id
    token_enc   TEXT NOT NULL,
    last4       TEXT NOT NULL,
    email       TEXT,                       -- Webshare account e-mail, shown to recognise the account
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    updated_by  TEXT
);
CREATE TRIGGER webshare_tokens_user_gone AFTER DELETE ON users
BEGIN
    DELETE FROM webshare_tokens WHERE owner = OLD.id;
END;

-- A user can be linked to a sub-user of the admin's Webshare account; their usage is read from it.
ALTER TABLE users ADD COLUMN webshare_subuser_id TEXT;
ALTER TABLE users ADD COLUMN webshare_subuser_label TEXT;
