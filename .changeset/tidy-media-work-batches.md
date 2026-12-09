---
"emdash": patch
---

Fixes media usage indexing on large D1 sites reading far more rows than it needs, which could overload the database and fail other requests. Picking up, finishing, retrying and publishing indexing work now reads rows in proportion to the batch instead of the whole queue or many times the batch. Failure logs now include the underlying cause and PostgreSQL's error code and detail, and keep the original error when scheduling its retry also fails. On PostgreSQL, a failed media usage update now reports its own error instead of a follow-up cleanup error.
