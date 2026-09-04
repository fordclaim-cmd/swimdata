-- One tenant running an unbounded report must not be everyone else's outage.
alter role authenticated set statement_timeout = '10s';
alter role authenticated set idle_in_transaction_session_timeout = '30s';
alter role anon set statement_timeout = '5s';
;
