import { createClient } from "@supabase/supabase-js";

const env = process.env;
const json = (body, status = 200) => Response.json(body, { status });

async function post(url, headers, body) {
  const r = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(25000),
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const SYSTEM = "You are Defence AI, a helpful assistant. Reply in the user's language. Put code in fenced blocks.";

async function gemini(msgs) {
  const model = env.GEMINI_MODEL || "gemini-2.0-flash";
  const d = await post(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    { "x-goog-api-key": env.GEMINI_API_KEY },
    {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: msgs.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
    }
  );
  return d.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || "").join("");
}

const openaiLike = (url, key, model) => async (msgs) => {
  const d = await post(
    url,
    { Authorization: `Bearer ${key}` },
    { model, messages: [{ role: "system", content: SYSTEM }, ...msgs] }
  );
  return d.choices?.[0]?.message?.content;
};

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  let spent = false, uid;
  try {
    const token = req.headers.get("authorization")?.replace("Bearer ", "");
    const { data: auth } = await db.auth.getUser(token || "none");
    if (!auth?.user) return json({ error: "Please sign in again." }, 401);
    uid = auth.user.id;

    const { message, mode = "fast", chatId } = await req.json().catch(() => ({}));
    const text = typeof message === "string" ? message.trim() : "";
    if (!text || text.length > 4000) return json({ error: "Message must be 1-4000 characters." }, 400);

    let history = [];
    if (chatId) {
      const { data: chat } = await db.from("chats").select("id").eq("id", chatId).eq("user_id", uid).maybeSingle();
      if (!chat) return json({ error: "Chat not found." }, 404);
      const { data } = await db
        .from("messages")
        .select("role,content")
        .eq("chat_id", chatId)
        .order("id", { ascending: false })
        .limit(10);
      history = (data || []).reverse();
    }

    const { data: left, error: spendError } = await db.rpc("spend_credit", { uid });
    if (spendError) throw spendError;
    if (left === null) return json({ error: "আপনার ক্রেডিট শেষ। Invite Bonus দিয়ে আরও ক্রেডিট নিন।" }, 402);
    spent = true;

    const g = env.GEMINI_API_KEY && ["Gemini", gemini];
    const oa = (m) => env.OPENAI_API_KEY && ["OpenAI", openaiLike("https://api.openai.com/v1/chat/completions", env.OPENAI_API_KEY, m)];
    const ds = env.DEEPSEEK_API_KEY && ["DeepSeek", openaiLike("https://api.deepseek.com/chat/completions", env.DEEPSEEK_API_KEY, env.DEEPSEEK_MODEL || "deepseek-chat")];

    const order = (mode === "fast"
      ? [g, oa(env.OPENAI_FAST_MODEL || "gpt-4o-mini"), ds]
      : [oa(env.OPENAI_SMART_MODEL || "gpt-4o"), g, ds]
    ).filter(Boolean).slice(0, 2);

    const msgs = [...history, { role: "user", content: text }];
    let reply, used;
    for (const [name, call] of order) {
      try {
        reply = await call(msgs);
        if (reply) { used = name; break; }
      } catch (e) {
        console.error(name, e.message);
      }
    }
    if (!reply) throw new Error("All providers failed");

    let id = chatId;
    if (!id) {
      const { data, error } = await db.from("chats").insert({ user_id: uid, title: text.slice(0, 40) }).select("id").single();
      if (error) throw error;
      id = data.id;
    }

    const { error } = await db.from("messages").insert([
      { chat_id: id, role: "user", content: text },
      { chat_id: id, role: "assistant", content: reply },
    ]);
    if (error) throw error;

    return json({ reply, chatId: id, credits: left, model: used });
  } catch (e) {
    console.error(e.message);
    if (spent) await db.rpc("refund_credit", { uid });
    return json({ error: "Something went wrong. Your credit was not used." }, 500);
  }
};
