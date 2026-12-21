-- Past claims from data/claims_history.csv (last 90 days). Run after schema.sql. Safe to run twice.
insert into claims (order_ref, phone, email, claim_type, items, amount_paise, status, claim_date, source) values
  ('CX-1079', '+919454615679', 'vikram.nair80@example.com', 'refund', '[{"sku":"PIL-SQ-SER-30","quantity":1}]'::jsonb, 59900, 'refunded', '2026-12-17', 'history'),
  ('CX-1082', '+917586629619', 'pooja.das63@example.com', 'missing', '[{"sku":"PIL-SPF-50","quantity":1}]'::jsonb, 0, 'replaced', '2026-11-11', 'history'),
  ('CX-1083', '+917586629619', 'pooja.das63@example.com', 'missing', '[{"sku":"PIL-RM-OIL-200","quantity":1}]'::jsonb, 0, 'replaced', '2026-12-06', 'history'),
  ('CX-1085', '+918721264647', 'isha.reddy39@example.com', 'missing', '[{"sku":"PIL-RD-LIP-10","quantity":1}]'::jsonb, 0, 'replaced', '2026-10-22', 'history'),
  ('CX-1086', '+918721264647', 'isha.reddy39@example.com', 'missing', '[{"sku":"PIL-AL-GEL-150","quantity":1}]'::jsonb, 0, 'replaced', '2026-12-01', 'history'),
  ('CX-1101', '+919836403761', 'sahil.nair67@example.com', 'refund', '[{"sku":"PIL-VC-CRM-50","quantity":1}]'::jsonb, 49900, 'refunded', '2026-12-19', 'history')
on conflict do nothing;
