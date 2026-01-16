require('dns').setDefaultResultOrder('ipv4first');
require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const cron = require('node-cron');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const API_URL = process.env.INDEXER_API_URL || 'http://135.181.116.124:8080/api/v1/metrics/indexer/status';

// Alert thresholds
const EVM_BLOCKS_THRESHOLD = 1000;
const PCHAIN_BLOCKS_THRESHOLD = 100;

// Initialize bot
const bot = new TelegramBot(BOT_TOKEN, { polling: true });

console.log('Bot started successfully!');

// Fetch indexer status from API
async function fetchIndexerStatus() {
  try {
    const response = await fetch(API_URL);
    if (!response.ok) {
      throw new Error(`HTTP error: ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    return { error: error.message };
  }
}

// Check for alert conditions
function checkAlerts(data) {
  const issues = [];

  if (data.error) {
    issues.push(`Connection failed: ${data.error} - Indexer may have crashed`);
    return issues;
  }

  // Check overall health
  if (data.healthy === false) {
    issues.push('Healthy: false - Something is wrong');
  }

  // Check EVM chains
  if (data.evm && Array.isArray(data.evm)) {
    data.evm.forEach((chain, index) => {
      const chainName = chain.name || `Chain ${index + 1}`;

      if (chain.blocks_behind > EVM_BLOCKS_THRESHOLD) {
        issues.push(`EVM ${chainName}: ${chain.blocks_behind} blocks behind (threshold: ${EVM_BLOCKS_THRESHOLD})`);
      }

      if (chain.is_synced === false) {
        issues.push(`EVM ${chainName}: Not synced`);
      }
    });
  }

  // Check P-Chain
  if (data.pchain && data.pchain.blocks_behind > PCHAIN_BLOCKS_THRESHOLD) {
    issues.push(`P-Chain: ${data.pchain.blocks_behind} blocks behind (threshold: ${PCHAIN_BLOCKS_THRESHOLD})`);
  }

  return issues;
}

// Format status message for /status command
function formatStatusMessage(data) {
  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);

  if (data.error) {
    return `INDEXER STATUS\n\nConnection Failed: ${data.error}\n\nLast checked: ${timestamp}`;
  }

  let message = `INDEXER STATUS\n\n`;
  message += `Overall: ${data.healthy ? 'Healthy' : 'Unhealthy'}\n\n`;

  // EVM Chains status
  if (data.evm && Array.isArray(data.evm)) {
    message += `EVM Chains:\n`;
    data.evm.forEach((chain, index) => {
      const chainName = chain.name || `Chain ${index + 1}`;
      const syncStatus = chain.is_synced ? 'Synced' : 'Not Synced';
      const blocksBehind = chain.blocks_behind || 0;
      const status = chain.is_synced && blocksBehind <= EVM_BLOCKS_THRESHOLD ? 'OK' : 'WARN';
      message += `  ${status === 'OK' ? '[OK]' : '[!!]'} ${chainName}: ${syncStatus} (${blocksBehind} blocks behind)\n`;
    });
    message += '\n';
  }

  // P-Chain status
  if (data.pchain) {
    const pchainBehind = data.pchain.blocks_behind || 0;
    const pchainStatus = pchainBehind <= PCHAIN_BLOCKS_THRESHOLD ? 'OK' : 'WARN';
    message += `P-Chain: ${pchainStatus === 'OK' ? '[OK]' : '[!!]'} ${pchainBehind} blocks behind\n\n`;
  }

  message += `Last checked: ${timestamp}`;
  return message;
}

// Send alert message
async function sendAlert(issues) {
  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);

  let message = `INDEXER ALERT\n\nIssues detected:\n`;
  issues.forEach(issue => {
    message += `- ${issue}\n`;
  });
  message += `\nChecked at: ${timestamp}`;

  try {
    await bot.sendMessage(CHAT_ID, message);
    console.log(`Alert sent: ${issues.length} issue(s)`);
  } catch (error) {
    console.error('Failed to send alert:', error.message);
  }
}

// Perform status check
async function performCheck(sendIfHealthy = false) {
  console.log('Performing scheduled check...');
  const data = await fetchIndexerStatus();
  const issues = checkAlerts(data);

  if (issues.length > 0) {
    await sendAlert(issues);
  } else if (sendIfHealthy) {
    return formatStatusMessage(data);
  } else {
    console.log('All checks passed - no alerts needed');
  }

  return issues.length > 0 ? null : formatStatusMessage(data);
}

// /status command handler
bot.onText(/\/status/, async (msg) => {
  const chatId = msg.chat.id;
  console.log(`/status command received from chat ${chatId}`);

  const data = await fetchIndexerStatus();
  const message = formatStatusMessage(data);

  await bot.sendMessage(chatId, message);
});

// /start command handler
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const message = `L1Beat Indexer Alert Bot\n\nCommands:\n/status - Check current indexer status\n/chatid - Get your chat ID for configuration\n\nThis bot checks the indexer every 15 minutes and sends alerts if issues are detected.\n\nYour chat ID: ${chatId}`;

  await bot.sendMessage(chatId, message);
});

// /chatid command handler (helper to get chat ID)
bot.onText(/\/chatid/, async (msg) => {
  const chatId = msg.chat.id;
  await bot.sendMessage(chatId, `Your chat ID is: ${chatId}`);
});

// Schedule check every 15 minutes
cron.schedule('*/15 * * * *', () => {
  performCheck();
});

// Initial check on startup
console.log('Running initial status check...');
performCheck().then(() => {
  console.log('Initial check complete. Bot is now monitoring every 15 minutes.');
});

// Handle errors
bot.on('polling_error', (error) => {
  console.error('Polling error:', error.message);
});
