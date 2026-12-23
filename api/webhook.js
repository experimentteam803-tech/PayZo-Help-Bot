// api/webhook.js

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = process.env.ADMIN_ID;
const ADMIN_USERNAME = "ton_surge_help";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const FIREBASE_DB_URL = (
  process.env.FIREBASE_DB_URL ||
  "https://telegram-mini-bot-c5449-default-rtdb.firebaseio.com"
).replace(/\/$/, "");
const APP_NAME = "PayZo";

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function tgCall(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

// ==========================================
// 🔥 FIREBASE LIVE DATA + RECENT CHAT HISTORY
// ==========================================
async function fetchUserFirebaseReport(userId) {
  try {
    const [userRes, settingsRes] = await Promise.all([
      fetch(`${FIREBASE_DB_URL}/users/${userId}.json`),
      fetch(`${FIREBASE_DB_URL}/admin_settings.json`),
    ]);

    const user = userRes.ok ? await userRes.json() : null;
    const settings = settingsRes.ok ? await settingsRes.json() : {};

    if (!user) return { exists: false };

    const referrals = user.referrals || {};
    const refEntries = Object.values(referrals);
    const totalReferrals = refEntries.length;
    const validReferrals = refEntries.filter((r) => r.isValidUser === true).length;
    const pendingRefNames = refEntries
      .filter((r) => r.isValidUser !== true)
      .map((r) => r.name || "Friend")
      .slice(0, 5);

    const tasks = user.completed_tasks || {};
    const taskList = Object.values(tasks);
    const hasApprovedTask = taskList.some((t) => t.status === "Success");
    const pendingTaskCount = taskList.filter((t) => t.status === "Pending").length;

    const withdrawals = user.withdrawals || {};
    const wList = Object.values(withdrawals).sort(
      (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
    );
    const latestW = wList[0] || null;
    const latestWHoursAgo = latestW?.timestamp
      ? Math.round((Date.now() - latestW.timestamp) / 3600000)
      : null;

    const minUpi = Number(settings?.min_withdraw_upi ?? 1000);
    const minPaypal = Number(settings?.min_withdraw_paypal ?? 5000);
    const minCrypto = Number(settings?.min_withdraw_crypto ?? 5000);

    const isMiningNow = Boolean(user.miningEndTime && user.miningEndTime > Date.now());
    const minRequiredRefs = 5;
    const isEligibleToWithdraw =
      validReferrals >= minRequiredRefs &&
      hasApprovedTask &&
      (user.coins || 0) >= minUpi;

    return {
      exists: true,
      userName: user.userName || "Miner",
      coins: user.coins || 0,
      adsWatched: user.adsWatched || 0,
      miningAdsReq: Number(settings?.mining_req ?? 10),
      miningRatePerHour: Number(settings?.mining_rate_per_hour ?? 250),
      isMiningNow,
      totalReferrals,
      validReferrals,
      minRequiredRefs,
      pendingRefNames,
      hasApprovedTask,
      pendingTaskCount,
      withdrawalsCount: wList.length,
      latestWithdrawal: latestW
        ? {
            amount: latestW.amount,
            method: latestW.method,
            status: latestW.status,
            hoursAgo: latestWHoursAgo,
          }
        : null,
      limits: { upi: minUpi, paypal: minPaypal, crypto: minCrypto },
      isEligibleToWithdraw,
    };
  } catch (err) {
    console.error("Firebase fetch error:", err);
    return { exists: false, error: true };
  }
}

async function fetchRecentChatHistory(userId) {
  try {
    const res = await fetch(
      `${FIREBASE_DB_URL}/support_logs/${userId}.json?orderBy=%22$key%22&limitToLast=4`
    );
    if (!res.ok) return [];
    const data = await res.json();
    if (!data) return [];
    return Object.values(data).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  } catch (e) {
    return [];
  }
}

// ==========================================
// 🖼️ TELEGRAM PHOTO -> BASE64 FOR AI VISION
// ==========================================
async function downloadTelegramPhotoBase64(photoArray) {
  try {
    const chosen = photoArray[Math.min(photoArray.length - 1, 2)];
    const fileRes = await tgCall("getFile", { file_id: chosen.file_id });
    if (!fileRes.ok || !fileRes.result?.file_path) return null;

    const imgRes = await fetch(
      `https://api.telegram.org/file/bot${BOT_TOKEN}/${fileRes.result.file_path}`
    );
    if (!imgRes.ok) return null;

    const buf = await imgRes.arrayBuffer();
    return {
      mimeType: "image/jpeg",
      data: Buffer.from(buf).toString("base64"),
    };
  } catch (e) {
    console.error("Photo download error:", e);
    return null;
  }
}

// ==========================================
// 🤖 GEMINI AI HUMAN-LIKE SUPPORT ANALYZER
// ==========================================
async function analyzeWithAI({ userText, imagePart, report, chatHistory, firstName, userId }) {
  if (!GEMINI_API_KEY) return { error: "GEMINI_API_KEY missing in Vercel" };

  const historyText = chatHistory.length
    ? chatHistory
        .map((c) => `User: "${c.userMessage}" -> Support: "${c.aiReply}"`)
        .join("\n")
    : "No prior messages.";

  const systemPrompt = `
You are "Alex", a friendly, smart, real-human Senior Support Specialist for ${APP_NAME} (a Telegram Mini App crypto/coin mining platform).
NEVER say you are an AI, bot, or automated system. Speak naturally, warmly, and clearly like a real human support agent.

EXACT APP RULES & HOW EVERYTHING WORKS:
1. Earth Mining Cycle:
   - First, watch the required ads (${report?.miningAdsReq || 10} ads) on the Home screen to unlock "Start Earth Mining".
   - One mining cycle = 1 full hour (60 minutes) of active Earth Mining after tapping "Start Earth Mining". It earns around ${report?.miningRatePerHour || 250} coins/hour automatically.
2. Referrals (Valid vs Pending):
   - You earn an instant signup bonus + 5% lifetime commission on your friend's mining.
   - A referred friend shows as "PENDING" until they complete at least 1 full Earth Mining cycle (1 hour session). Once they finish 1 mining cycle, they automatically turn "VALID".
3. Withdrawal Requirements:
   - Minimum 5 Valid Referrals required (anti-bot fraud protection).
   - Security verification ads during withdrawal.
   - Also requires at least 1 approved Sponsor Task (from the floating 🎯 target icon on the right side of the app; wait 10s, submit for verification, and wait for approval). Note: Only mention the sponsor task gently if the user already has 5/5 valid referrals and Task is still No ❌, OR if they specifically ask about tasks/why withdrawal still isn't working at 5/5 referrals!
   - Minimum coins: UPI = ${report?.limits?.upi || 1000}, PayPal = ${report?.limits?.paypal || 5000}, Crypto (USDT on TON Network ONLY) = ${report?.limits?.crypto || 5000}.
4. Payout Processing Time:
   - Once requested, payouts are verified and credited within 24 hours.

LIVE FIREBASE ACCOUNT DATA FOR ${firstName} (ID: ${userId}):
${JSON.stringify(report, null, 2)}

RECENT CONVERSATION HISTORY WITH THIS USER:
${historyText}

STRICT RULES FOR "escalate_to_admin":
- Set "escalate_to_admin": FALSE for 90% of queries! Specifically FALSE when:
  * User asks any general or how-to question ("One mining cycle complete means?", "How does mining work?", "How much time to withdraw?", "Why is my referral pending?", "Which network for crypto?"). Explain clearly in simple, friendly human language!
  * User sends a screenshot of "Withdrawal Requirement (X / 5 Valid Referrals)" or asks why they can't withdraw when validReferrals < 5 OR coins < minimum limit. Use their exact live numbers + mention pending friend names from pendingRefNames!
  * User has 5/5 valid referrals (` + "`validReferrals >= 5`" + `) BUT ` + "`hasApprovedTask === false`" + `: Gently tell them they've already nailed the 5 valid referrals! Now they just need to complete & get 1 quick Sponsor Task approved (tap the floating 🎯 icon inside the app) to unlock withdrawals!
  * User says short replies like "yes", "ok", "thanks", "hello", "hi" -> respond warmly based on the Recent Conversation History & their Firebase status!
  * User asks about a Pending withdrawal under 24 hours old -> reassure them warmly.
- Set "escalate_to_admin": TRUE ONLY when:
  * ` + "`isEligibleToWithdraw === true`" + ` (5+ valid refs, approved task, enough coins) AND user still faces a withdrawal/technical bug!
  * User has a Pending withdrawal older than 24 hours, OR disputes a Rejected/missing payout!
  * User reports a broken app bug, video promotion review dispute, or explicitly insists on talking to a human manager after getting an answer.

LANGUAGE & FORMAT:
- Match the user's language: clear friendly English by default, or natural Hinglish if user writes in Hindi/Hinglish.
- Keep replies warm, helpful, and easy to read (3-6 lines).
- Use ONLY Telegram HTML tags (<b>, <i>). Never use markdown (** or #).

Respond ONLY with valid JSON:
{
  "reply_to_user": "string",
  "escalate_to_admin": boolean,
  "escalation_reason": "short 1-line reason for Admin or empty string",
  "detected_topic": "withdrawal | referral | mining | task | payout_delay | bug | general"
}
`.trim();

  const parts = [];
  if (imagePart) parts.push({ inlineData: imagePart });
  parts.push({
    text: userText
      ? `User's latest message: "${userText}"`
      : "User sent this screenshot/image with no text. Read the screenshot carefully and help them like a real human agent using their Firebase account data.",
  });

  const modelConfigs = [
    { name: "gemini-3.8-flash", thinkingLevel: "low" },
    { name: "gemini-3.6-flash", thinkingLevel: "minimal" },
    { name: "gemini-3.5-flash-lite", thinkingLevel: "minimal" },
  ];

  let lastError = "Unknown error";

  for (const cfg of modelConfigs) {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${cfg.name}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
          },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 2048,
              responseMimeType: "application/json",
              thinkingConfig: { thinkingLevel: cfg.thinkingLevel },
            },
          }),
        }
      );

      const data = await apiRes.json();

      if (!apiRes.ok) {
        lastError = `${cfg.name} HTTP ${apiRes.status}: ${data?.error?.message || "Failed"}`;
        console.warn(lastError);
        continue;
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        lastError = `${cfg.name}: Empty response (${data?.candidates?.[0]?.finishReason || "unknown"})`;
        continue;
      }

      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawText);
      if (parsed && parsed.reply_to_user) {
        return { success: true, model: cfg.name, result: parsed };
      }
    } catch (err) {
      lastError = `${cfg.name}: ${err.message}`;
      console.error(lastError);
    }
  }
  return { error: lastError };
}

// Smart Fallback (sirf tab chalta hai jab Gemini key missing/down ho)
function fallbackDecision(userText, report, hasMedia) {
  const t = (userText || "").toLowerCase().trim();
  const name = escapeHtml(report?.userName || "there");

  // Greetings / Short acknowledgements
  if (/^(hi|hello|hey|ok|okay|yes|yeah|haan|ji|thanks|thank you|thx)[!. ]*$/i.test(t)) {
    if (report?.exists && report.validReferrals < report.minRequiredRefs) {
      return {
        escalate_to_admin: false,
        detected_topic: "greeting_status",
        escalation_reason: "",
        reply_to_user:
          `Hey <b>${name}</b>! 👋 How can I help you today?\n\n` +
          `I checked your account: you currently have <b>${report.coins.toLocaleString()} Coins</b> and <b>${report.validReferrals}/${report.minRequiredRefs} Valid Referrals</b>.\n` +
          `Feel free to ask any question about mining, referrals, or withdrawals!`,
      };
    }
    return {
      escalate_to_admin: false,
      detected_topic: "greeting",
      escalation_reason: "",
      reply_to_user: `Hey <b>${name}</b>! 👋 Please let me know what question or issue you have, and I'll check your account right away!`,
    };
  }

  // Mining cycle questions
  if (t.includes("mining") || t.includes("cycle") || t.includes("ad")) {
    return {
      escalate_to_admin: false,
      detected_topic: "mining",
      escalation_reason: "",
      reply_to_user:
        `Hi <b>${name}</b>! Great question 😊\n\n` +
        `One <b>Earth Mining cycle</b> means watching the required ads on the Home screen, tapping <b>Start Earth Mining</b>, and letting the full <b>1-hour mining timer</b> finish.\n` +
        `When your referred friend completes 1 full mining cycle, their status automatically changes from <i>Pending</i> to <b>Valid</b>!`,
    };
  }

  // Withdrawal / Referral questions
  if (
    t.includes("withdraw") ||
    t.includes("payout") ||
    t.includes("refer") ||
    t.includes("payment") ||
    t.includes("task") ||
    hasMedia
  ) {
    if (report?.exists && report.validReferrals < report.minRequiredRefs) {
      const pendingNote = report.pendingRefNames?.length
        ? `\n\n📌 Friends still pending their 1st mining: <b>${escapeHtml(report.pendingRefNames.join(", "))}</b>`
        : "";
      return {
        escalate_to_admin: false,
        detected_topic: "withdrawal_referral_req",
        escalation_reason: "",
        reply_to_user:
          `Hi <b>${name}</b>! I just checked your live account.\n\n` +
          `You currently have <b>${report.validReferrals} / ${report.minRequiredRefs} Valid Referrals</b> (${report.totalReferrals} total invited). ` +
          `A friend counts as <b>Valid</b> once they complete 1 full Earth Mining session (1 hour).${pendingNote}\n\n` +
          `Once ${report.minRequiredRefs - report.validReferrals} more friend(s) finish 1 mining cycle, you'll be all set! 🚀`,
      };
    }

    if (report?.exists && report.validReferrals >= report.minRequiredRefs && !report.hasApprovedTask) {
      return {
        escalate_to_admin: false,
        detected_topic: "task_requirement",
        escalation_reason: "",
        reply_to_user:
          `Hi <b>${name}</b>! Awesome job getting <b>${report.validReferrals}/${report.minRequiredRefs} Valid Referrals</b>! 🎉\n\n` +
          `To unlock withdrawals, just complete <b>1 Sponsor Task</b> (tap the floating 🎯 icon inside the app) and wait for it to be approved. Once approved, payouts are processed within 24 hours!`,
      };
    }
  }

  return {
    escalate_to_admin: true,
    detected_topic: "manual_review",
    escalation_reason: "Needs manual Admin response.",
    reply_to_user:
      `Hi <b>${name}</b>! Thanks for reaching out to <b>${APP_NAME} Support</b>.\n\n` +
      `I've forwarded your message along with your account details to our Senior Support Specialist — you'll get a personal reply right here shortly! ⏳`,
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("PayZo Smart AI Support Webhook Active!");
  }

  try {
    const update = req.body;

    // 1. INLINE BUTTONS
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message.chat.id;
      const data = cq.data;

      await tgCall("answerCallbackQuery", { callback_query_id: cq.id });

      const faqResponses = {
        faq_withdraw:
          `💸 <b>Withdrawal Guidelines</b>\n\n` +
          `• <b>Processing Time:</b> Credited within <b>24 hours</b>.\n` +
          `• <b>Requirement:</b> Minimum <b>5 Valid Referrals</b> (each friend must finish 1 full mining cycle).\n` +
          `• <b>Crypto:</b> Use <b>TON Network</b> USDT address only.\n\n` +
          `✍️ <i>Ask me anything or send a screenshot below to check your live status!</i>`,
        faq_mining:
          `⛏️ <b>Mining & Ads Support</b>\n\n` +
          `• Watch the required ads on Home to unlock <b>Start Earth Mining</b>.\n` +
          `• Each mining cycle runs for <b>1 hour</b> and credits yield automatically.\n\n` +
          `✍️ <i>Facing an issue? Describe it below!</i>`,
        faq_referral:
          `👥 <b>Referral Program</b>\n\n` +
          `• Instant signup bonus + <b>5% lifetime commission</b> on your friend's mining.\n` +
          `• Friends turn <b>VALID</b> after completing 1 full Earth Mining cycle.\n\n` +
          `✍️ <i>Want me to check which friends are pending? Just ask below!</i>`,
        faq_contact:
          `💬 <b>Direct Support</b>\n\n` +
          `Go ahead and type your question or send a screenshot — I'm checking your account live!`,
      };

      if (faqResponses[data]) {
        await tgCall("sendMessage", {
          chat_id: chatId,
          text: faqResponses[data],
          parse_mode: "HTML",
        });
      }
      return res.status(200).json({ ok: true });
    }

    const msg = update.message;
    if (!msg) return res.status(200).json({ ok: true });

    const chatId = msg.chat.id;
    const from = msg.from || {};
    const firstName = escapeHtml(from.first_name || "Miner");
    const username = from.username ? `@${escapeHtml(from.username)}` : "No Username";
    const text = msg.text || msg.caption || "";

    const isAdmin =
      (ADMIN_ID && String(chatId) === String(ADMIN_ID)) ||
      (from.username && from.username.toLowerCase() === ADMIN_USERNAME);

    // 2. ADMIN COMMANDS & REPLY
    if (isAdmin) {
      if (text.startsWith("/start")) {
        await tgCall("sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text:
            `🛡️ <b>Admin Smart Support Panel</b>\n\n` +
            `🆔 <b>Admin Chat ID:</b> <code>${chatId}</code>\n\n` +
            `📌 <b>Commands:</b>\n` +
            `• Swipe/Reply on any ticket/log to message that user.\n` +
            `• Reply <code>/resolved</code> to close a ticket.\n` +
            `• Send <code>/check USER_ID</code> for live Firebase stats.\n` +
            `• Send <code>/aicheck</code> to test if Gemini AI is working.`,
        });
        return res.status(200).json({ ok: true });
      }

      if (text.startsWith("/aicheck")) {
        const testRes = await analyzeWithAI({
          userText: "One mining cycle complete means?",
          imagePart: null,
          report: { exists: true, userName: "Test", coins: 5000, validReferrals: 0, minRequiredRefs: 5, totalReferrals: 1, pendingRefNames: ["Rahul"], hasApprovedTask: false, limits: { upi: 1000 } },
          chatHistory: [],
          firstName: "Test",
          userId: "000",
        });

        await tgCall("sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text: testRes.success
            ? `✅ <b>Gemini AI is WORKING!</b>\nModel: <code>${testRes.model}</code>\nSample reply:\n<i>${escapeHtml(testRes.result.reply_to_user)}</i>`
            : `❌ <b>Gemini AI Failed!</b>\nReason: <code>${escapeHtml(testRes.error)}</code>\n\n👉 Check <b>GEMINI_API_KEY</b> in Vercel → Settings → Environment Variables and Redeploy.`,
        });
        return res.status(200).json({ ok: true });
      }

      if (text.startsWith("/check")) {
        const targetId = text.replace("/check", "").trim();
        if (!targetId) {
          await tgCall("sendMessage", { chat_id: chatId, text: "Usage: /check 123456789" });
          return res.status(200).json({ ok: true });
        }
        const rep = await fetchUserFirebaseReport(targetId);
        if (!rep.exists) {
          await tgCall("sendMessage", {
            chat_id: chatId,
            text: `❌ User <code>${escapeHtml(targetId)}</code> not found in Firebase.`,
            parse_mode: "HTML",
          });
        } else {
          await tgCall("sendMessage", {
            chat_id: chatId,
            parse_mode: "HTML",
            text:
              `📊 <b>Live Firebase: ${escapeHtml(rep.userName)}</b>\n` +
              `🆔 ID: <code>${escapeHtml(targetId)}</code>\n` +
              `🪙 Coins: <b>${rep.coins.toLocaleString()}</b>\n` +
              `👥 Referrals: <b>${rep.validReferrals}/${rep.minRequiredRefs} Valid</b> (${rep.totalReferrals} total)\n` +
              `🎯 Approved Task: <b>${rep.hasApprovedTask ? "Yes ✅" : "No ❌"}</b> (Pending: ${rep.pendingTaskCount})\n` +
              `💸 Last Withdraw: <b>${rep.latestWithdrawal ? `${rep.latestWithdrawal.amount} (${rep.latestWithdrawal.status}, ${rep.latestWithdrawal.hoursAgo}h ago)` : "None"}</b>\n` +
              `✅ Eligible: <b>${rep.isEligibleToWithdraw ? "YES ✅" : "NO ❌"}</b>`,
          });
        }
        return res.status(200).json({ ok: true });
      }

      if (msg.reply_to_message) {
        const refText = msg.reply_to_message.text || msg.reply_to_message.caption || "";
        const match = refText.match(/#UID_(\d+)/);
        if (!match) {
          await tgCall("sendMessage", { chat_id: chatId, text: "⚠️ No #UID_ found in replied message." });
          return res.status(200).json({ ok: true });
        }

        const targetUserId = match[1];
        if (text.trim().toLowerCase() === "/resolved") {
          const sent = await tgCall("sendMessage", {
            chat_id: targetUserId,
            parse_mode: "HTML",
            text:
              `✅ <b>Support Ticket Resolved</b>\n\n` +
              `Your support request has been marked as resolved by our team. Feel free to reach out anytime!\n\n` +
              `Thank you for using <b>${APP_NAME}</b> 🚀`,
          });
          await tgCall("sendMessage", {
            chat_id: chatId,
            parse_mode: "HTML",
            text: sent.ok ? `✅ Closed ticket for <code>${targetUserId}</code>.` : `❌ Failed to reach user.`,
          });
          return res.status(200).json({ ok: true });
        }

        let result;
        if (msg.photo) {
          result = await tgCall("sendPhoto", {
            chat_id: targetUserId,
            photo: msg.photo[msg.photo.length - 1].file_id,
            caption: `🛡️ <b>${APP_NAME} Support Reply:</b>\n\n${escapeHtml(text)}`,
            parse_mode: "HTML",
          });
        } else if (msg.document) {
          result = await tgCall("sendDocument", {
            chat_id: targetUserId,
            document: msg.document.file_id,
            caption: `🛡️ <b>${APP_NAME} Support Reply:</b>\n\n${escapeHtml(text)}`,
            parse_mode: "HTML",
          });
        } else if (msg.video) {
          result = await tgCall("sendVideo", {
            chat_id: targetUserId,
            video: msg.video.file_id,
            caption: `🛡️ <b>${APP_NAME} Support Reply:</b>\n\n${escapeHtml(text)}`,
            parse_mode: "HTML",
          });
        } else if (text) {
          result = await tgCall("sendMessage", {
            chat_id: targetUserId,
            parse_mode: "HTML",
            text: `🛡️ <b>${APP_NAME} Support Reply:</b>\n\n${escapeHtml(text)}`,
          });
        }

        await tgCall("sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text: result?.ok
            ? `✅ Reply delivered to User <code>${targetUserId}</code>.`
            : `❌ Failed: ${escapeHtml(result?.description || "Error")}`,
        });
        return res.status(200).json({ ok: true });
      }

      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "ℹ️ Swipe/Reply on a user message to answer them, or send /aicheck or /check USER_ID.",
      });
      return res.status(200).json({ ok: true });
    }

    // 3. USER /start
    if (text.startsWith("/start")) {
      await tgCall("sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text:
          `👋 <b>Welcome to ${APP_NAME} Support, ${firstName}!</b>\n\n` +
          `I'm here to help you with withdrawals, referrals, mining, or any account issues.\n\n` +
          `🆔 <b>Your Account ID:</b> <code>${from.id}</code>\n\n` +
          `✍️ <b>How can I help?</b>\n` +
          `Simply <b>type your question or send a screenshot</b> right here — I can check your live account status immediately!`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: "💸 Withdrawal Issue", callback_data: "faq_withdraw" },
              { text: "⛏️ Mining / Ads", callback_data: "faq_mining" },
            ],
            [
              { text: "👥 Referral Help", callback_data: "faq_referral" },
              { text: "💬 Write Message", callback_data: "faq_contact" },
            ],
          ],
        },
      });
      return res.status(200).json({ ok: true });
    }

    // 4. USER MESSAGE / PHOTO -> AI + FIREBASE + HISTORY
    await tgCall("sendChatAction", { chat_id: chatId, action: "typing" });

    const [report, chatHistory, imagePart] = await Promise.all([
      fetchUserFirebaseReport(from.id),
      fetchRecentChatHistory(from.id),
      msg.photo ? downloadTelegramPhotoBase64(msg.photo) : Promise.resolve(null),
    ]);

    const hasMedia = Boolean(msg.photo || msg.video || msg.document || msg.voice);

    const aiResponse = await analyzeWithAI({
      userText: text,
      imagePart,
      report,
      chatHistory,
      firstName,
      userId: from.id,
    });

    const usedAI = Boolean(aiResponse?.success);
    const decision = usedAI
      ? aiResponse.result
      : fallbackDecision(text, report, hasMedia);

    // User ko human-like reply bhejein
    await tgCall("sendMessage", {
      chat_id: chatId,
      parse_mode: "HTML",
      text: decision.reply_to_user,
    });

    // Firebase history me save karein
    try {
      await fetch(`${FIREBASE_DB_URL}/support_logs/${from.id}.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userName: firstName,
          username,
          userMessage: text || "[Media]",
          aiReply: decision.reply_to_user.replace(/<[^>]*>/g, ""),
          topic: decision.detected_topic || "general",
          usedAI,
          escalated: Boolean(decision.escalate_to_admin),
          timestamp: Date.now(),
        }),
      });
    } catch (logErr) {
      console.error("Firebase log error:", logErr);
    }

    // Admin ko Log / Alert bhejein
    const logTargetId = process.env.LOG_CHAT_ID || ADMIN_ID;
    if (logTargetId) {
      const isUrgent = Boolean(decision.escalate_to_admin);
      const ticketId = `TKT-${Date.now().toString().slice(-5)}`;
      const clip = (s = "", max = 260) => (s.length > max ? s.slice(0, max) + "..." : s);
      const cleanAiPlain = decision.reply_to_user.replace(/<[^>]*>/g, "");

      const fbSummary = report.exists
        ? `🪙 Coins: <b>${report.coins.toLocaleString()}</b> | 👥 Valid Refs: <b>${report.validReferrals}/${report.minRequiredRefs}</b> (${report.totalReferrals} total)\n` +
          `🎯 Task: <b>${report.hasApprovedTask ? "Yes ✅" : "No ❌"}</b> | Eligible: <b>${report.isEligibleToWithdraw ? "YES ✅" : "NO ❌"}</b>\n` +
          `💸 Last Withdraw: <b>${report.latestWithdrawal ? `${report.latestWithdrawal.amount} (${report.latestWithdrawal.status}, ${report.latestWithdrawal.hoursAgo}h ago)` : "None"}</b>`
        : `⚠️ <i>User record not found in Firebase</i>`;

      const engineTag = usedAI ? `🧠 AI (${aiResponse.model})` : `⚙️ Fallback (${escapeHtml(aiResponse?.error || "No Key")})`;
      const headerLine = isUrgent
        ? `🚨 <b>ADMIN SUPPORT ALERT</b> (${ticketId})`
        : `🤖 <b>AI AUTO-HANDLED LOG</b> (${ticketId})`;

      const statusLine = isUrgent
        ? `⚠️ <b>Alert Reason:</b> ${escapeHtml(decision.escalation_reason || "Needs manual review")}`
        : `✅ <b>Status:</b> Auto-handled (${engineTag})`;

      const fullLogMessage =
        `${headerLine}\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `👤 <b>User:</b> ${firstName} (${username})\n` +
        `🆔 <b>ID:</b> <code>${from.id}</code> | #UID_${from.id}\n` +
        `📌 <b>Topic:</b> ${escapeHtml(decision.detected_topic || "support")}\n` +
        `${statusLine}\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `📊 <b>Firebase:</b>\n${fbSummary}\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `💬 <b>User Asked:</b>\n${escapeHtml(text || "[Media Attached]")}\n\n` +
        `🤖 <b>Bot Replied:</b>\n${escapeHtml(cleanAiPlain)}\n\n` +
        `<i>↩️ Swipe & Reply here to message this user manually.</i>`;

      const safeMediaCaption =
        `${headerLine}\n` +
        `👤 ${firstName} (${username}) | #UID_${from.id}\n` +
        `${statusLine}\n\n` +
        `💬 <b>User:</b> ${escapeHtml(clip(text || "[Media]", 220))}\n` +
        `🤖 <b>Bot:</b> ${escapeHtml(clip(cleanAiPlain, 320))}\n\n` +
        `<i>↩️ Reply to answer user.</i>`;

      const targetChat = isUrgent && ADMIN_ID ? ADMIN_ID : logTargetId;
      const silentFlag = !isUrgent;

      if (msg.photo) {
        await tgCall("sendPhoto", {
          chat_id: targetChat,
          photo: msg.photo[msg.photo.length - 1].file_id,
          caption: safeMediaCaption,
          parse_mode: "HTML",
          disable_notification: silentFlag,
        });
      } else if (msg.document) {
        await tgCall("sendDocument", {
          chat_id: targetChat,
          document: msg.document.file_id,
          caption: safeMediaCaption,
          parse_mode: "HTML",
          disable_notification: silentFlag,
        });
      } else if (msg.video) {
        await tgCall("sendVideo", {
          chat_id: targetChat,
          video: msg.video.file_id,
          caption: safeMediaCaption,
          parse_mode: "HTML",
          disable_notification: silentFlag,
        });
      } else {
        await tgCall("sendMessage", {
          chat_id: targetChat,
          text: fullLogMessage,
          parse_mode: "HTML",
          disable_notification: silentFlag,
        });
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
