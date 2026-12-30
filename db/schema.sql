-- Load this file after creating the onboarding database.
-- Docker example:
--   docker exec -i mysql mysql -uroot -proot onboarding < db/schema.sql

-- Cases created or uploaded from the UI.
CREATE TABLE IF NOT EXISTS cases (
  id VARCHAR(40) PRIMARY KEY,
  source VARCHAR(20) NOT NULL,
  payload JSON NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- One row per agent review. input is the case, output is the full run result.
CREATE TABLE IF NOT EXISTS runs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  case_id VARCHAR(40) NOT NULL,
  mode VARCHAR(20) NOT NULL,
  status VARCHAR(20) NOT NULL,
  input JSON NOT NULL,
  output JSON NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Human approve/reject records. Agents never write this table.
CREATE TABLE IF NOT EXISTS decisions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  run_id INT NOT NULL UNIQUE,
  decision VARCHAR(10) NOT NULL,
  reviewer VARCHAR(80) NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (run_id) REFERENCES runs(id)
);
