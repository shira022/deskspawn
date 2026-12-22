# ADR-001: Hybrid architecture — agent loop with template-driven code generation

## Status
accepted

## Context
In the early stage of the project, we considered the overall design of an AI-driven application development platform. The code generation approach of existing AI development tools (such as Bolt.diy) had the problems of quality variance from free-form generation and insufficient verification of the generated code. On the other hand, fully fixed templates would impair the user's freedom.

## Decision
Adopt a hybrid approach that combines an agent loop (plan -> implement -> verify -> fix) with template-driven code generation. Generation starts from a template, and the AI extends it step by step.

## Consequences
- It became possible to achieve both stability of generation quality and user freedom
- An operating model was established in which each phase of the agent loop is codified as a skill
- Maintaining the templates becomes an ongoing burden
