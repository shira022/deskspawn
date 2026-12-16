# ADR-002: Database layer moved from Prisma to sqlx

## Status
accepted

## Context
In the initial design, Prisma (Node.js based) was considered for database access. However, once the architecture was settled on using Rust (Tauri) as the shell, we judged that unifying the database access layer natively in Rust would reduce the process boundary and be superior in both type safety and performance.

## Decision
Adopt the Rust-based sqlx (SQLite support, compile-time query verification) as the database foundation. Prisma is not adopted.

## Consequences
- The database can be accessed directly inside the Rust process, without going through a Node process
- Compile-time query verification reduces runtime errors
- SQLite migrations are managed with `sqlx migrate`
