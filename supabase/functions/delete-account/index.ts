// Deletes the caller's own account. This needs administrator rights, which exist only
// here inside Supabase: the website itself never holds a service key.
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { ok: false });
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Who is asking comes from the verified login, never from the request body.
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return json(401, { ok: false });
  const uid = data.user.id;

  for (const bucket of ["avatars", "project-files"]) {
    const files: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      const { data: items, error: listError } = await admin.storage.from(bucket).list(dir, { limit: 1000 });
      if (listError) throw listError;
      for (const item of items ?? []) {
        const path = `${dir}/${item.name}`;
        if (item.id) files.push(path);
        else if (depth < 4) await walk(path, depth + 1);
      }
    };
    try {
      await walk(uid, 0);
      for (let i = 0; i < files.length; i += 100) {
        const { error: rmError } = await admin.storage.from(bucket).remove(files.slice(i, i + 100));
        if (rmError) throw rmError;
      }
    } catch {
      return json(500, { ok: false, step: "files" });
    }
  }

  const { error: delError } = await admin.auth.admin.deleteUser(uid);
  return delError ? json(500, { ok: false, step: "account" }) : json(200, { ok: true });
});
