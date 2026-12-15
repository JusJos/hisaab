-- Hisaab schema. Idempotent: applied on every API start.
--
-- Every synced table (entries, cards, words, plans) has the same shape for offline sync:
--   id        made on the phone, so a row has its id before it ever reaches the server (and a retried upload
--             is recognised, not duplicated)
--   deleted   a tombstone instead of DELETE, so other devices learn about the delete
--   clock     field -> hybrid logical clock of its last write, for per-field last-writer-wins merges
--   seq       this user's change counter when the row last changed: a device asks "what changed after N?"

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    phone       text UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),  -- E.164; NULL for passkey-only accounts
    name        text NOT NULL DEFAULT '',
    lang        text NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'hi')),
    tz_minutes  int  NOT NULL DEFAULT 330,  -- minutes east of UTC; India is +5:30 all year
    seq         bigint NOT NULL DEFAULT 0,  -- last change number handed out (see "seq" above)
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- One pending code per phone number. Only a keyed hash is stored: a database leak reveals no codes.
CREATE TABLE IF NOT EXISTS otp_codes (
    phone       text PRIMARY KEY,
    code_hash   bytea NOT NULL,
    expires_at  timestamptz NOT NULL,
    attempts    int NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    name        text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    last_seen   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_by_user ON devices (user_id);

-- Opaque session tokens, stored as SHA-256: signing a device out is deleting a row (a JWT can't be revoked).
CREATE TABLE IF NOT EXISTS sessions (
    token_hash  bytea PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    device_id   uuid NOT NULL REFERENCES devices ON DELETE CASCADE,
    scope       text NOT NULL DEFAULT 'full' CHECK (scope IN ('full', 'add')),  -- 'add': the Siri shortcut key
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_by_device ON sessions (device_id);

-- Databases made before passkeys required a phone number.
ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;

-- Passkeys (WebAuthn). The private key stays on the phone (or the user's iCloud / Google keychain); this is the
-- public half, which can only check signatures, so a leak of this table signs nobody in.
CREATE TABLE IF NOT EXISTS passkeys (
    id          bytea PRIMARY KEY,                -- credential id, chosen by the authenticator
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    public_key  bytea NOT NULL,                   -- COSE key
    sign_count  bigint NOT NULL DEFAULT 0,        -- goes up with each use on keys that count; 0 for synced ones
    transports  text[] NOT NULL DEFAULT '{}',
    synced      boolean NOT NULL DEFAULT false,   -- backed up to a keychain, so it survives a lost phone
    name        text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    last_used   timestamptz
);
CREATE INDEX IF NOT EXISTS passkeys_by_user ON passkeys (user_id);

-- One recovery code per user, for a lost phone. Using it replaces it. Stored as SHA-256: the code is 80 random
-- bits, so (like a session token) there's nothing to guess from the hash.
CREATE TABLE IF NOT EXISTS recovery_codes (
    user_id     uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    code_hash   bytea NOT NULL UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cards (
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id          uuid NOT NULL,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    aliases     text[] NOT NULL DEFAULT '{}',
    bill_day    smallint CHECK (bill_day BETWEEN 1 AND 31),   -- statement date
    due_day     smallint CHECK (due_day BETWEEN 1 AND 31),    -- payment due date
    limit_paise bigint CHECK (limit_paise > 0),
    deleted     boolean NOT NULL DEFAULT false,
    clock       jsonb NOT NULL DEFAULT '{}',
    seq         bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS entries (
    user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id            uuid NOT NULL,
    kind          text NOT NULL CHECK (kind IN ('expense', 'income', 'transfer', 'lend', 'borrow', 'repay', 'collect')),
    amount_paise  bigint NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 1000000000000),
    occurred_on   date NOT NULL,
    category      text,
    note          text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
    person        text CHECK (length(person) <= 60),
    from_account  text,
    to_account    text,
    said          text NOT NULL DEFAULT '' CHECK (length(said) <= 2000),  -- what was typed or spoken
    deleted       boolean NOT NULL DEFAULT false,
    clock         jsonb NOT NULL DEFAULT '{}',
    seq           bigint NOT NULL DEFAULT 0,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS entries_by_day ON entries (user_id, occurred_on DESC, created_at DESC, id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS entries_by_seq ON entries (user_id, seq);

-- Double-entry postings, derived from each entry by the C++ core (the same code the phone runs).
CREATE TABLE IF NOT EXISTS postings (
    user_id     uuid NOT NULL,
    entry_id    uuid NOT NULL,
    account     text NOT NULL,  -- asset:cash, asset:bank, liability:card:<id>, expense:food, income:salary...
    paise       bigint NOT NULL CHECK (paise <> 0),
    occurred_on date NOT NULL,
    FOREIGN KEY (user_id, entry_id) REFERENCES entries ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS postings_by_entry ON postings (user_id, entry_id);
CREATE INDEX IF NOT EXISTS postings_by_account ON postings (user_id, account, occurred_on);

-- The double-entry rule, enforced by the database itself: at commit, every entry touched in the transaction
-- must have postings that sum to exactly zero. Deferred, so an entry's postings can be replaced one by one.
CREATE OR REPLACE FUNCTION postings_must_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r record := coalesce(NEW, OLD);
    total bigint;
BEGIN
    SELECT coalesce(sum(paise), 0) INTO total FROM postings WHERE user_id = r.user_id AND entry_id = r.entry_id;
    IF total <> 0 THEN
        RAISE EXCEPTION 'postings of entry % sum to % paise, not 0', r.entry_id, total USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS postings_balance ON postings;
CREATE CONSTRAINT TRIGGER postings_balance AFTER INSERT OR UPDATE OR DELETE ON postings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION postings_must_balance();

-- Words you taught it: "bhaiya ki dukaan" means groceries. The id is derived from the word on the phone,
-- so two devices teaching the same word update one row instead of creating two.
CREATE TABLE IF NOT EXISTS words (
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id          uuid NOT NULL,
    word        text NOT NULL CHECK (length(word) BETWEEN 1 AND 60),
    category    text NOT NULL,
    deleted     boolean NOT NULL DEFAULT false,
    clock       jsonb NOT NULL DEFAULT '{}',
    seq         bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
);

-- Your categories: new ones ("Cigarettes"), sub-categories (Food › Zomato) and changes to the built-in ones
-- (hide "Insurance", rename "Food"). An entry names a category by id: a built-in id ("food"), or "e:<row id>"
-- for one of yours that spends and "i:<row id>" for one that earns, so every layer can check an entry's kind
-- against its category without a lookup. A row that changes a built-in has builtin set and a fixed id per
-- built-in (b0000000-0000-4000-8000-<its place in the list>, see store.builtin_row_id), so two phones editing
-- "food" edit the same row.
CREATE TABLE IF NOT EXISTS categories (
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id          uuid NOT NULL,
    kind        text NOT NULL CHECK (kind IN ('expense', 'income')),
    builtin     text,                             -- the built-in this row changes; NULL for your own
    name        text NOT NULL DEFAULT '' CHECK (length(name) <= 40),  -- '' on a built-in: its usual name
    icon        text NOT NULL DEFAULT '' CHECK (length(icon) <= 16),
    parent      text,                             -- a category id: Zomato's is 'food'
    words       text[] NOT NULL DEFAULT '{}',     -- what you call it: zomato, sutta
    hidden      boolean NOT NULL DEFAULT false,   -- left out of lists and pickers; old entries keep it
    deleted     boolean NOT NULL DEFAULT false,
    clock       jsonb NOT NULL DEFAULT '{}',
    seq         bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
);

-- Things to pay or receive later: bills, card dues, money owed. Shown on the timeline; reminders are sent for
-- them. Marking one done creates the entry and records it here.
CREATE TABLE IF NOT EXISTS plans (
    user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    id            uuid NOT NULL,
    kind          text CHECK (kind IN ('pay', 'receive')),
    title         text NOT NULL DEFAULT '' CHECK (length(title) <= 80),
    category      text,
    person        text CHECK (length(person) <= 60),
    card_id       uuid,
    amount_paise  bigint CHECK (amount_paise > 0 AND amount_paise <= 1000000000000),
    due_on        date,
    repeat        text NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'monthly')),
    done_on       date,
    entry_id      uuid,
    deleted       boolean NOT NULL DEFAULT false,
    clock         jsonb NOT NULL DEFAULT '{}',
    seq           bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS plans_by_due ON plans (due_on) WHERE NOT deleted AND done_on IS NULL;
CREATE INDEX IF NOT EXISTS plans_by_seq ON plans (user_id, seq);
CREATE INDEX IF NOT EXISTS cards_by_seq ON cards (user_id, seq);
CREATE INDEX IF NOT EXISTS words_by_seq ON words (user_id, seq);
CREATE INDEX IF NOT EXISTS categories_by_seq ON categories (user_id, seq);

-- Web push: where to reach each signed-in device, the server's VAPID key pair, and which reminders were sent
-- (the primary key makes a reminder go out once per item per day, however many workers run the scheduler).
CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint    text PRIMARY KEY CHECK (length(endpoint) <= 1000),
    user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    device_id   uuid NOT NULL REFERENCES devices ON DELETE CASCADE,
    p256dh      text NOT NULL,
    auth        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_by_user ON push_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS server_keys (
    name   text PRIMARY KEY,
    value  text NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders_sent (
    user_id  uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    key      text NOT NULL,
    day      date NOT NULL,
    sent_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key, day)
);
