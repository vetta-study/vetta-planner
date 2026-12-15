# Fix login crash on empty password

## Problem
Submitting the login form with an empty password field throws an
unhandled exception in the client.

## Plan
1. Add a client-side guard before submit.
2. Add a regression test.
