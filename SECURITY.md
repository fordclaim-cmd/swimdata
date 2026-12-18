# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the **Security** tab of this
repository and choose **Report a vulnerability**. Include the steps to
reproduce it and what an attacker could reach.

We aim to acknowledge a report within three business days and to tell you
what we will do about it within ten.

## Scope

In scope: this repository's code, the web app at https://www.onepolerapp.com,
and its Supabase Edge Functions.

Out of scope: denial-of-service and load testing, social engineering, and
testing against other people's accounts or data. Use an account you own.

## Keys in this repository

The Supabase URL, project id and publishable (anon) key that appear in this
code are public by design: they ship to every browser. Access is enforced by
Row Level Security and by authorization checks in the Edge Functions, not by
keeping those values secret. Service-role keys and other secrets live only in
Supabase and Vercel secret storage.
