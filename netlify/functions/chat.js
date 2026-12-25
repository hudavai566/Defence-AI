const { createClient } = require("@supabase/supabase-js");

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    const authHeader = event.headers.authorization || "";
    const token = authHeader.replace("Bearer ", "").trim();
    if (!token) {
      return { statusCode: 401, body: JSON.stringify({ error: "Login required" }) };
    }

    // ইউজার ভেরিফাই
    const { data: userData, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !userData?.user) {
      return { statusCode: 401, body: JSON.stringify({ error: "Invalid session" }) };
    }
    const user = userData.user;

    const { prompt, model = "gemini" } = JSON.parse(event.body || "{}");
    if (!prompt || !prompt.trim()) {
      return { statusCode: 400, body: JSON.stringify({ error: "Prompt is empty" }) };
    }

    // ক্রেডিট চেক
    const { data: profile } = await supabase
      .from("profiles")
      .select("credits")
      .eq("id", user.id)
      .single();

    if (!profile || profile.credits <= 0) {
      return {
        statusCode: 402,
        body: JSON.stringify({ error: "আপনার ফ্রি ক্রেডিট শেষ। Invite Bonus দিয়ে আরও ক্রেডিট পান।" }),
      };
    }

    let replyText = "";

    // ১. Gemini API
    if (model === "gemini") {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "Gemini API error");
      replyText = data.candidates?.[0]?.content?.parts?.[0]?.text || "No response";
    }
    // ২. OpenAI API
    else if (model === "openai") {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: prompt }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "OpenAI API error");
      replyText = data.choices?.[0]?.message?.content || "No response";
    }
    // ৩. DeepSeek (পরে API key বসালেই চালু হবে)
    else if (model === "deepseek") {
      if (!process.env.DEEPSEEK_API_KEY) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: "DeepSeek API এখনো যুক্ত করা হয়নি।" }),
        };
      }
      const res = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "deepseek-chat",
          messages: [{ role: "user", content: prompt }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "DeepSeek API error");
      replyText = data.choices?.[0]?.message?.content || "No response";
    }

    // ১ ক্রেডিট কমানো ও চ্যাট সেভ করা
    const newCredits = profile.credits - 1;
    await supabase.from("profiles").update({ credits: newCredits }).eq("id", user.id);
    await supabase.from("messages").insert([
      { user_id: user.id, role: "user", model, content: prompt },
      { user_id: user.id, role: "assistant", model, content: replyText },
    ]);

    return {
      statusCode: 200,
      body: JSON.stringify({ reply: replyText, credits: newCredits, model }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: err.message || "Server error" }),
    };
  }
};
