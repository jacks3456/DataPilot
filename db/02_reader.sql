\set ON_ERROR_STOP on
\getenv reader_password READER_PASSWORD
ALTER ROLE datapilot_reader PASSWORD :'reader_password';
