// api/webhook.js

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = process.env.ADMIN_ID; // Numeric Chat ID of @Ton_Surge_help
const ADMIN_USERNAME = "ton_surge_help"; // Lowercase without @
const APP_NAME = "PayZo";

// HTML special chars escape karne ke liye (taaki user message se bot crash na ho)
function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Telegram API call helper
async function tgCall(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("CoinMine Support Bot Webhook is Active!");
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
          `• <b>Processing Time:</b> Withdrawals are verified and credited within <b>24 hours</b>.\n` +
          `• <b>Security Requirement:</b> Minimum <b>5 Valid Referrals</b> (each friend must complete at least 1 mining cycle) and required verification ads.\n` +
          `• <b>Crypto Network:</b> Always submit a <b>TON Network</b> USDT address.\n\n` +
          `✍️ <i>Still facing an issue? Please type your question or send a screenshot below!</i>`,

        faq_mining:
          `⛏️ <b>Mining & Ads Support</b>\n\n` +
          `• Complete the required ads on the Home screen to unlock the <b>Start Earth Mining</b> button.\n` +
          `• Each mining session runs for 1 hour and credits yield automatically.\n` +
          `• If an ad doesn't load, wait 10 seconds or switch your internet connection.\n\n` +
          `✍️ <i>Need further help? Write your message or send a screenshot below!</i>`,

        faq_referral:
          `👥 <b>Referral Program Info</b>\n\n` +
          `• Share your invite link from the <b>Referral Hub</b>.\n` +
          `• You earn an instant signup reward + <b>5% lifetime commission</b> on your friend's mining.\n` +
          `• A friend becomes a <b>Valid Miner</b> only after completing their 1st mining session.\n\n` +
          `✍️ <i>Have a specific referral issue? Type it below and our team will check!</i>`,

        faq_contact:
          `💬 <b>Direct Support Ticket</b>\n\n` +
          `Please type your problem, question, or send a screenshot right here.\n` +
          `Our support team will review it and get back to you shortly!`,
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
      // Admin /start -> Show Chat ID & Instructions
      if (text.startsWith("/start")) {
        await tgCall("sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text:
            `🛡️ <b>Admin Support Panel Active</b>\n\n` +
            `Welcome, <b>${firstName}</b> (${username})!\n` +
            `🆔 <b>Your Admin Chat ID:</b> <code>${chatId}</code>\n\n` +
            `📌 <b>Setup Check:</b> Make sure <code>ADMIN_ID=${chatId}</code> is added in Vercel Environment Variables so user tickets route directly to you.\n\n` +
            `💡 <b>How to Reply to Users:</b>\n` +
            `• Simply <b>Swipe / Reply</b> to any user ticket message.\n` +
            `• You can send text, photos, or documents as a reply.\n` +
            `• Reply with <code>/resolved</code> to close a ticket professionally.`,
        });
        return res.status(200).json({ ok: true });
      }

      // Admin replying to a user ticket
      if (msg.reply_to_message) {
        const refText = msg.reply_to_message.text || msg.reply_to_message.caption || "";
        const match = refText.match(/#UID_(\d+)/);

        if (!match) {
          await tgCall("sendMessage", {
            chat_id: chatId,
            text: "⚠️ Could not find User ID (#UID_...) in the replied message.",
          });
          return res.status(200).json({ ok: true });
        }

        const targetUserId = match[1];

        // Command: /resolved
        if (text.trim().toLowerCase() === "/resolved") {
          const sent = await tgCall("sendMessage", {
            chat_id: targetUserId,
            parse_mode: "HTML",
            text:
              `✅ <b>Support Ticket Resolved</b>\n\n` +
              `Your support request has been marked as resolved by our team.\n` +
              `If you need any further assistance in the future, simply send us a message anytime!\n\n` +
              `Thank you for using <b>${APP_NAME}</b> 🚀`,
          });

          await tgCall("sendMessage", {
            chat_id: chatId,
            text: sent.ok
              ? `✅ Ticket closed & notification sent to user <code>${targetUserId}</code>.`
              : `❌ Failed to send (User may have blocked the bot).`,
            parse_mode: "HTML",
          });
          return res.status(200).json({ ok: true });
        }

        // Forward Admin's Text / Photo / Document / Video / Voice to User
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
        } else if (msg.voice) {
          result = await tgCall("sendVoice", {
            chat_id: targetUserId,
            voice: msg.voice.file_id,
            caption: `🛡️ <b>${APP_NAME} Support Reply</b>`,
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
          text:
            result && result.ok
              ? `✅ Reply successfully delivered to User <code>${targetUserId}</code>.`
              : `❌ Delivery failed: ${escapeHtml(result?.description || "Unknown error")}`,
        });
        return res.status(200).json({ ok: true });
      }

      // Admin typed normal message without replying
      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "ℹ️ Please swipe/reply on a specific user ticket message to send a reply to that user.",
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
          `👋 <b>Welcome to ${APP_NAME} Official Support, ${firstName}!</b>\n\n` +
          `We are here to assist you with any questions, technical issues, or payout inquiries.\n\n` +
          `🆔 <b>Your Account ID:</b> <code>${from.id}</code>\n\n` +
          `✍️ <b>How to get help:</b>\n` +
          `Simply <b>type your problem or question below</b> (you can also attach a screenshot), or choose a quick topic:`,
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
    // 4. USER SENDS SUPPORT MESSAGE / SCREENSHOT
    // ==========================================
    if (!ADMIN_ID) {
      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "⚠️ Support system is currently initializing. Please try again in a few minutes.",
      });
      return res.status(200).json({ ok: true });
    }

    const ticketId = `TKT-${Date.now().toString().slice(-5)}`;
    const adminHeader =
      `📩 <b>NEW SUPPORT TICKET</b> (${ticketId})\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `👤 <b>User:</b> ${firstName} (${username})\n` +
      `🆔 <b>User ID:</b> <code>${from.id}</code>\n` +
      `🏷️ <b>Tag:</b> #UID_${from.id}\n` +
      `━━━━━━━━━━━━━━━━━━\n`;

    let forwardedOk = false;

    if (msg.photo) {
      const photoId = msg.photo[msg.photo.length - 1].file_id;
      const r = await tgCall("sendPhoto", {
        chat_id: ADMIN_ID,
        photo: photoId,
        caption: `${adminHeader}🖼️ <b>Caption:</b> ${escapeHtml(text || "No caption")}\n\n<i>↩️ Reply to this message to answer user.</i>`,
        parse_mode: "HTML",
      });
      forwardedOk = r.ok;
    } else if (msg.document) {
      const r = await tgCall("sendDocument", {
        chat_id: ADMIN_ID,
        document: msg.document.file_id,
        caption: `${adminHeader}📎 <b>File Note:</b> ${escapeHtml(text || "No caption")}\n\n<i>↩️ Reply to this message to answer user.</i>`,
        parse_mode: "HTML",
      });
      forwardedOk = r.ok;
    } else if (msg.video) {
      const r = await tgCall("sendVideo", {
        chat_id: ADMIN_ID,
        video: msg.video.file_id,
        caption: `${adminHeader}🎥 <b>Video Note:</b> ${escapeHtml(text || "No caption")}\n\n<i>↩️ Reply to this message to answer user.</i>`,
        parse_mode: "HTML",
      });
      forwardedOk = r.ok;
    } else if (msg.voice) {
      const r = await tgCall("sendVoice", {
        chat_id: ADMIN_ID,
        voice: msg.voice.file_id,
        caption: `${adminHeader}🎤 <i>Voice message attached. Reply to answer.</i>`,
        parse_mode: "HTML",
      });
      forwardedOk = r.ok;
    } else if (text) {
      const r = await tgCall("sendMessage", {
        chat_id: ADMIN_ID,
        text: `${adminHeader}💬 <b>Message:</b>\n${escapeHtml(text)}\n\n<i>↩️ Reply to this message to answer user.</i>`,
        parse_mode: "HTML",
      });
      forwardedOk = r.ok;
    } else {
      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "⚠️ Please send a text message, photo, or video describing your issue.",
      });
      return res.status(200).json({ ok: true });
    }

    if (forwardedOk) {
      await tgCall("sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text:
          `✅ <b>Message Sent Successfully!</b>\n\n` +
          `🎫 <b>Ticket ID:</b> <code>${ticketId}</code>\n` +
          `Thank you for reaching out to <b>${APP_NAME} Support</b>. Your message has been forwarded to our support team.\n\n` +
          `⏳ <i>You will receive a reply right here in this chat shortly.</i>`,
      });
    } else {
      await tgCall("sendMessage", {
        chat_id: chatId,
        text: "❌ Unable to deliver your message right now. Please try again shortly.",
      });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: true });
  }
}
