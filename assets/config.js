// SMT games — backend config.
// The anon key is a public client key (it is meant to ship in the browser).
// It is locked to the rooms/moves tables by row-level security.
window.SMT_CONFIG = {
  SUPABASE_URL: 'https://lbpneleokdudnzjhbgwh.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxicG5lbGVva2R1ZG56amhiZ3doIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc5NTY5NjQsImV4cCI6MjExMzUzMjk2NH0.MFfl1jAB8MPA9Mol_VN99NcB7X6kf9bh_ZIQwopDTcA',
  APP_NAME: 'SMT'
};
