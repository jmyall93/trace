-- Add Company HQ provisioning metadata without changing existing trial access or passwords.
ALTER TABLE companies ADD COLUMN plan TEXT NOT NULL DEFAULT 'trial';
ALTER TABLE companies ADD COLUMN seat_limit INTEGER NOT NULL DEFAULT 1 CHECK (seat_limit BETWEEN 1 AND 10000);
ALTER TABLE companies ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'trial' CHECK (access_mode IN ('trial','managed'));
ALTER TABLE users ADD COLUMN name TEXT;
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin','manager','member','viewer','technician','requester'));
ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1));
UPDATE companies SET seat_limit=max(1,(SELECT count(*) FROM users WHERE company_id=companies.id AND active=1));
CREATE INDEX idx_users_company_active ON users(company_id,active);

CREATE TABLE hq_audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  company_id TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trace_seat_limit_on_insert BEFORE INSERT ON users
WHEN NEW.active=1 AND (SELECT count(*) FROM users WHERE company_id=NEW.company_id AND active=1)>=(SELECT seat_limit FROM companies WHERE id=NEW.company_id)
BEGIN SELECT RAISE(ABORT,'trace_seat_limit_reached'); END;
CREATE TRIGGER trace_seat_limit_on_reactivate BEFORE UPDATE OF active ON users
WHEN OLD.active=0 AND NEW.active=1 AND (SELECT count(*) FROM users WHERE company_id=NEW.company_id AND active=1)>=(SELECT seat_limit FROM companies WHERE id=NEW.company_id)
BEGIN SELECT RAISE(ABORT,'trace_seat_limit_reached'); END;
CREATE TRIGGER trace_seat_limit_on_company BEFORE UPDATE OF seat_limit ON companies
WHEN NEW.seat_limit<(SELECT count(*) FROM users WHERE company_id=OLD.id AND active=1)
BEGIN SELECT RAISE(ABORT,'trace_seat_limit_below_active'); END;
CREATE TRIGGER trace_last_admin BEFORE UPDATE OF role,active ON users
WHEN OLD.role='admin' AND OLD.active=1 AND (NEW.role<>'admin' OR NEW.active=0)
AND NOT EXISTS (SELECT 1 FROM users WHERE company_id=OLD.company_id AND role='admin' AND active=1 AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'trace_last_admin'); END;
