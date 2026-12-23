---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Our API uses postgres.js against the Supabase transaction pooler. Is this ready for production?

```js
import postgres from 'postgres';
export const sql = postgres(process.env.POOLER_URL, { prepare: false, max: 10 });

export const dashboard = (id) =>
  Promise.all([
    sql`select count(*) from orders where org_id = ${id}`,
    sql`select sum(total) from orders where org_id = ${id}`,
    sql`select * from alerts where org_id = ${id} limit 5`,
  ]);
```
