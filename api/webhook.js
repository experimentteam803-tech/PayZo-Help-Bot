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
// 🔥 FIREBASE LIVE DATA FETCHER
// ==========================================
async function fetchUserFirebaseReport(userId) {
  try {
    const [userRes, settingsRes] = await Promise.all([
      fetch(`${FIREBASE_DB_URL}/users/${userId}.json`),
      fetch(`${FIREBASE_DB_URL}/admin_settings.json`),
    ]);

    const user = userRes.ok ? await userRes.json() : null;
    const settings = settingsRes.ok ? await settingsRes.json() : {};

    if (!user) {
      return { exists: false };
    }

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

// ==========================================
// 🖼️ TELEGRAM PHOTO -> BASE64 FOR AI VISION
// ==========================================
async function downloadTelegramPhotoBase64(photoArray) {
  try {
    // Medium-high resolution pick karte hain (fast & sharp)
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
async function analyzeWithAI({ userText, imagePart, report, firstName, userId }) {
  if (!GEMINI_API_KEY) return null;

  const systemPrompt = `
You are "Alex", a warm, polite, real human Senior Support Agent for ${APP_NAME}, a Telegram Mini App crypto/coin mining platform.
Never mention you are an AI or bot. Talk naturally like a real human support specialist.

APP RULES:
1. Withdrawal Eligibility Requirements:
   - Minimum 5 Valid Referrals required (a referred friend only becomes "Valid" AFTER they complete at least 1 full Earth Mining session).
   - Security verification ads + at least 1 Sponsor Task approval required. (Note: Keep sponsor task requirement subtle unless user asks specifically about tasks; mainly explain Valid Referrals if < 5, and if >= 5 referrals + no approved task, politely mention completing an available sponsor task from the floating target icon).
   - Minimum withdrawal: UPI = ${report?.limits?.upi || 1000} coins, PayPal = ${report?.limits?.paypal || 5000} coins, Crypto (USDT-TON) = ${report?.limits?.crypto || 5000} coins.
2. Payout Delivery:
   - Approved withdrawals are processed and credited within 24 hours.
3. Crypto Network:
   - USDT withdrawals only support the TON Network.

LIVE FIREBASE DATA FOR THIS USER (${firstName}, ID: ${userId}):
${JSON.stringify(report, null, 2)}

DECISION LOGIC FOR "escalate_to_admin":
- Set "escalate_to_admin": FALSE when:
  * User sends a screenshot of the "Withdrawal Requirement / 5 Valid Referrals" popup or asks why withdrawal isn't working AND their Firebase data shows validReferrals < 5 OR coins < minimum limit. Explain clearly using their exact numbers (e.g., how many total referrals vs valid referrals they have, and mention friend names from pendingRefNames who haven't mined yet!).
  * User asks about a Pending withdrawal that is less than 24 hours old. Reassure them warmly with exact hours remaining.
  * General how-to questions (mining, ads, referrals, TON network, exchange rate).
- Set "escalate_to_admin": TRUE when:
  * Everything in Firebase looks ELIGIBLE/VALID (isEligibleToWithdraw === true) and user is facing an issue or asking about withdrawal!
  * User has a Pending withdrawal older than 24 hours, OR a Rejected/missing payout dispute!
  * User reports a technical bug, hacked account, video promotion review issue, or sends an unrelated screenshot/query that needs human admin verification.
  * Firebase account was not found (exists === false) and user says they already use the app.

LANGUAGE RULE:
- Reply in professional, friendly English by default. If the user wrote in Hinglish/Hindi, reply in polite Hinglish/English mix so they understand easily.
- Keep reply concise (3-6 short lines), clear, and formatted with clean Telegram HTML (<b>, <i>) only (NO markdown ** or #).

Return ONLY valid JSON:
{
  "reply_to_user": "string (Telegram HTML safe)",
  "escalate_to_admin": boolean,
  "escalation_reason": "short 1-line summary for Admin",
  "detected_topic": "withdrawal | referral | mining | task | payout_delay | bug | general"
}
`.trim();

  const parts = [];
  if (imagePart) {
    parts.push({ inlineData: imagePart });
  }
  parts.push({
    text: userText
      ? `User message: "${userText}"`
      : "User sent this screenshot/image without caption. Analyze the image and check their Firebase account.",
  });

  const modelsToTry = ["gemini-3.8-flash", "gemini-3.6-flash"];

  for (const model of modelsToTry) {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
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
              temperature: 0.35,
              maxOutputTokens: 450,
              responseMimeType: "application/json",
            },
          }),
        }
      );

      if (!apiRes.ok) {
        console.warn(`Gemini ${model} failed:`, apiRes.status);
        continue;
      }

      const data = await apiRes.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;

      const parsed = JSON.parse(rawText);
      if (parsed && parsed.reply_to_user) {
        return parsed;
      }
    } catch (err) {
      console.error(`Gemini ${model} error:`, err);
    }
  }
  return null;
}

// Rule-based backup agar Gemini API key set na ho ya rate limit ho
function fallbackDecision(userText, report, hasMedia) {
  const t = (userText || "").toLowerCase();
  const isWithdrawOrRef =
    t.includes("withdraw") ||
    t.includes("payout") ||
    t.includes("refer") ||
    t.includes("payment") ||
    t.includes("paisa") ||
    t.includes("nikal") ||
    hasMedia;

  if (report?.exists && isWithdrawOrRef) {
    if (report.validReferrals < report.minRequiredRefs) {
      const pendingNote = report.pendingRefNames?.length
        ? `\n\n📌 Friends still pending their 1st mining: <b>${escapeHtml(report.pendingRefNames.join(", "))}</b>`
        : "";
      return {
        escalate_to_admin: false,
        detected_topic: "withdrawal_referral_req",
        escalation_reason: "",
        reply_to_user:
          `Hi <b>${escapeHtml(report.userName)}</b>! I just checked your live account details.\n\n` +
          `Currently you have <b>${report.validReferrals} / ${report.minRequiredRefs} Valid Referrals</b> (${report.totalReferrals} total invited).\n` +
          `A friend only counts as <b>Valid</b> after they complete at least <b>1 Earth Mining cycle</b>.${pendingNote}\n\n` +
          `Once ${report.minRequiredRefs - report.validReferrals} more friend(s) finish 1 mining session, your withdrawals will unlock automatically! 🚀`,
      };
    }

    if (
      report.latestWithdrawal &&
      report.latestWithdrawal.status === "Pending" &&
      (report.latestWithdrawal.hoursAgo ?? 0) < 24
    ) {
      return {
        escalate_to_admin: false,
        detected_topic: "payout_pending",
        escalation_reason: "",
        reply_to_user:
          `Hi <b>${escapeHtml(report.userName)}</b>! I checked your withdrawal of <b>${report.latestWithdrawal.amount} Coins</b> (${report.latestWithdrawal.method.toUpperCase()}).\n\n` +
          `It is currently <b>Pending</b> (submitted ${report.latestWithdrawal.hoursAgo}h ago). All payouts are verified and credited within <b>24 hours</b>, so please allow a little more time! ⏳`,
      };
    }

    if (report.isEligibleToWithdraw) {
      return {
        escalate_to_admin: true,
        detected_topic: "eligible_withdrawal_issue",
        escalation_reason: "User meets all withdrawal criteria (5+ Valid Refs & Approved Task) — needs Admin review.",
        reply_to_user:
          `Hi <b>${escapeHtml(report.userName)}</b>! I've verified your account — your coins, valid referrals (<b>${report.validReferrals}/${report.minRequiredRefs}</b>), and account checks all look completely fine! ✅\n\n` +
          `I've sent a priority alert with your full account report to our Senior Admin. You will receive a personal reply right here shortly.`,
      };
    }
  }

  return {
    escalate_to_admin: true,
    detected_topic: "general_support",
    escalation_reason: "Forwarded to Admin for manual assistance.",
    reply_to_user:
      `Thank you for reaching out to <b>${APP_NAME} Support</b>! ✅\n\n` +
      `Your message has been forwarded to our support team along with your account details. You will receive a reply right here shortly! ⏳`,
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("PayZo AI + Firebase Support Bot Active!");
  }

  try {
    const update = req.body;

    // ==========================================
    // 1. INLINE BUTTON CLICKS (FAQ & QUICK HELP)
    // ==========================================
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message.chat.id;
      const data = cq.data;

      await tgCall("answerCallbackQuery", { callback_query_id: cq.id });

      const faqResponses = {
        faq_withdraw:
          `💸 <b>Withdrawal Guidelines</b>\n\n` +
          `• <b>Processing Time:</b> Credited within <b>24 hours</b> after request.\n` +
          `• <b>Security Requirement:</b> Minimum <b>5 Valid Referrals</b> (each friend must complete 1 mining cycle).\n` +
          `• <b>Crypto Network:</b> Use <b>TON Network</b> USDT address only.\n\n` +
          `✍️ <i>Want me to check your live withdrawal status? Just ask or send your screenshot below!</i>`,

        faq_mining:
          `⛏️ <b>Mining & Ads Support</b>\n\n` +
          `• Watch the required ads on Home to unlock <b>Start Earth Mining</b>.\n` +
          `• Mining runs for 1 hour and credits coins automatically.\n\n` +
          `✍️ <i>Facing any bug? Type your issue or send a screenshot below!</i>`,

        faq_referral:
          `👥 <b>Referral Program Info</b>\n\n` +
          `• Earn instant signup coins + <b>5% lifetime commission</b> on your friend's mining.\n` +
          `• Friends show as <b>VALID</b> once they complete 1 mining cycle.\n\n` +
          `✍️ <i>Ask below if you want me to check which friends are pending!</i>`,

        faq_contact:
          `💬 <b>Direct Support</b>\n\n` +
          `Go ahead and type your question or send a screenshot — I'll check your account right away!`,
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

    // ==========================================
    // 2. ADMIN COMMANDS & REPLY SYSTEM
    // ==========================================
    if (isAdmin) {
      if (text.startsWith("/start")) {
        await tgCall("sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text:
            `🛡️ <b>Admin Smart Support Panel Active</b>\n\n` +
            `Welcome, <b>${firstName}</b> (${username})!\n` +
            `🆔 <b>Your Admin Chat ID:</b> <code>${chatId}</code>\n\n` +
            `📌 <b>Commands & Usage:</b>\n` +
            `• Swipe/Reply on any escalated ticket to reply directly to that user.\n` +
            `• Reply with <code>/resolved</code> to mark a ticket closed.\n` +
            `• Send <code>/check USER_ID</code> anytime to inspect a user's live Firebase stats.`,
        });
        return res.status(200).json({ ok: true });
      }

      // Admin command: /check <USER_ID>
      if (text.startsWith("/check")) {
        const targetId = text.replace("/check", "").trim();
        if (!targetId) {
          await tgCall("sendMessage", {
            chat_id: chatId,
            text: "Usage: /check 123456789",
          });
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
              `📊 <b>Live Firebase Report: ${escapeHtml(rep.userName)}</b>\n` +
              `🆔 ID: <code>${escapeHtml(targetId)}</code>\n` +
              `🪙 Coins: <b>${rep.coins.toLocaleString()}</b>\n` +
              `👥 Referrals: <b>${rep.validReferrals}/${rep.minRequiredRefs} Valid</b> (${rep.totalReferrals} total)\n` +
              `🎯 Approved Task: <b>${rep.hasApprovedTask ? "Yes ✅" : "No ❌"}</b> (Pending: ${rep.pendingTaskCount})\n` +
              `💸 Latest Withdrawal: <b>${rep.latestWithdrawal ? `${rep.latestWithdrawal.amount} (${rep.latestWithdrawal.status}, ${rep.latestWithdrawal.hoursAgo}h ago)` : "None"}</b>\n` +
              `✅ Eligible to Withdraw: <b>${rep.isEligibleToWithdraw ? "YES ✅" : "NO ❌"}</b>`,
          });
        }
        return res.status(200).json({ ok: true });
      }

      // Admin replying to an escalated ticket
      if (msg.reply_to_message) {
        const refText = msg.reply_to_message.text || msg.reply_to_message.caption || "";
        const match = refText.match(/#UID_(\d+)/);

        if (!match) {
          await tgCall("sendMessage", {
            chat_id: chatId,
            text: "⚠️ Could not find #UID_... in the replied message.",
          });
          return res.status(200).json({ ok: true });
        }

        const targetUserId = match[1];

        if (text.trim().toLowerCase() === "/resolved") {
          const sent = await tgCall("sendMessage", {
            chat_id: targetUserId,
            parse_mode: "HTML",
            text:
              `✅ <b>Support Ticket Resolved</b>\n\n` +
              `Your support request has been marked as resolved by our team.\n` +
              `Feel free to message us anytime if you need anything else!\n\n` +
              `Thank you for using <b>${APP_NAME}</b> 🚀`,
          });
          await tgCall("sendMessage", {
            chat_id: chatId,
            parse_mode: "HTML",
            text: sent.ok
              ? `✅ Ticket closed for User <code>${targetUserId}</code>.`
              : `❌ Failed to reach user.`,
          });
          return res.status(200).json({ ok: true });
        }

        let result;
        if (msg.photo) {
          const photoId = msg.photo[msg.photo.length - 1].file_id;
          result = await tgCall("sendPhoto", {
            chat_id: targetUserId,
            photo: photoId,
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
            : `❌ Delivery failed: ${escapeHtml(result?.description || "Error")}`,
        });
        return res.status(200).json({ ok: true });
      }

      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "ℹ️ Reply to a user ticket message to answer them, or use /check USER_ID.",
      });
      return res.status(200).json({ ok: true });
    }

    // ==========================================
    // 3. USER FLOW: /start COMMAND
    // ==========================================
    if (text.startsWith("/start")) {
      await tgCall("sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text:
          `👋 <b>Welcome to ${APP_NAME} Support, ${firstName}!</b>\n\n` +
          `I'm here to help you with withdrawals, referrals, mining, or any account issues.\n\n` +
          `🆔 <b>Your Account ID:</b> <code>${from.id}</code>\n\n` +
          `✍️ <b>How can I help?</b>\n` +
          `Simply <b>describe your issue or send a screenshot</b> right here — I can check your live account status immediately!`,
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

    // ==========================================
    // 4. USER MESSAGE / PHOTO -> AI + FIREBASE CHECK
    // ==========================================
    // "typing..." indicator taaki bilkul real human lage
    await tgCall("sendChatAction", { chat_id: chatId, action: "typing" });

    const [report, imagePart] = await Promise.all([
      fetchUserFirebaseReport(from.id),
      msg.photo ? downloadTelegramPhotoBase64(msg.photo) : Promise.resolve(null),
    ]);

    const hasMedia = Boolean(msg.photo || msg.video || msg.document || msg.voice);

    // AI se analyze karwayein; agar AI fail ho to rule-based backup chalega
    let decision = await analyzeWithAI({
      userText: text,
      imagePart,
      report,
      firstName,
      userId: from.id,
    });

    if (!decision) {
      decision = fallbackDecision(text, report, hasMedia);
    }

    // 1. User ko real human jaisa reply bhejein
    await tgCall("sendMessage", {
      chat_id: chatId,
      parse_mode: "HTML",
      text: decision.reply_to_user,
    });

    // 2. Chat ko Firebase me bhi log karein (Permanent History)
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
          escalated: Boolean(decision.escalate_to_admin),
          timestamp: Date.now(),
        }),
      });
    } catch (logErr) {
      console.error("Firebase log error:", logErr);
    }

    // 3. Admin ko hamesha dikhega (Urgent = Loud Alert, AI-Handled = Silent Log)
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

      const headerLine = isUrgent
        ? `🚨 <b>ADMIN SUPPORT ALERT</b> (${ticketId})`
        : `🤖 <b>AI AUTO-HANDLED LOG</b> (${ticketId})`;

      const statusLine = isUrgent
        ? `🧠 <b>Alert Reason:</b> ${escapeHtml(decision.escalation_reason || "Needs manual review")}`
        : `✅ <b>Status:</b> Auto-replied by AI (No action needed)`;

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

      // Media caption 1024 char limit se safe rakhne ke liye short version
      const safeMediaCaption =
        `${headerLine}\n` +
        `👤 ${firstName} (${username}) | #UID_${from.id}\n` +
        `${statusLine}\n\n` +
        `💬 <b>User:</b> ${escapeHtml(clip(text || "[Media]", 220))}\n` +
        `🤖 <b>Bot:</b> ${escapeHtml(clip(cleanAiPlain, 320))}\n\n` +
        `<i>↩️ Reply to answer user.</i>`;

      const targetChat = isUrgent && ADMIN_ID ? ADMIN_ID : logTargetId;
      const silentFlag = !isUrgent; // AI-handled logs bina sound (silent) aayenge

      if (msg.photo) {
        const photoId = msg.photo[msg.photo.length - 1].file_id;
        await tgCall("sendPhoto", {
          chat_id: targetChat,
          photo: photoId,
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
