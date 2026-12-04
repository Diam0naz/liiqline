# Privacy

Last updated: 4 December 2026

Liqline is a hackathon project. This page explains, in plain words, what data the app uses, where it goes, and what we keep. In short: **no accounts, no database, no ads, no tracking.**

## Cookies and browser storage

We don't use cookies for tracking, ads or analytics. The app keeps a few things in your browser's local storage, only so it works:

- **Your test wallet** (devnet only). If you press "Try with a test wallet", its secret key is saved in this browser so you keep the same wallet next time. It holds test money with no value. Anyone who can use this browser can use that wallet.
- **Your settings**: whether you closed this notice and whether you hid the step-by-step guide.

These stay on your device. We never see them. You can delete them at any time by clearing this site's data in your browser.

## What leaves your browser, and why

- **Blockchain reads and transactions.** Your browser talks to a Solana RPC provider (Helius) to read prices and balances and to send transactions you sign. That provider sees your IP address and the wallet addresses being read.
- **Loading a Jupiter Perps position.** The wallet address you type is sent to our server, which asks Jupiter's public API for that address's SOL positions. We don't store it.
- **Funding a test wallet** (devnet only). The new wallet's address goes to the PREDICT faucet, for test USDC, and to our server, for a little test SOL. Our server keeps your IP address in memory to limit how often one person can do this. It forgets it within 24 hours, or sooner when the server restarts.
- **The assistant.** When you chat with it, your messages and the app details it needs go from our server to the AI company that runs the model: Google (Gemini) or Anthropic (Claude). Those details are the position you entered, your public wallet address and its balances. Their own privacy terms apply. We don't save your conversation: it's gone when you close or reload the page. Please don't type secrets such as seed phrases or private keys into the chat.
- **Price data.** Our server fetches SOL prices from CoinGecko and Pyth. These requests carry none of your data.

## What is public by nature

Everything on a blockchain is public and permanent. That includes your wallet address, your trades, and any market you prove or settle. Anyone can see it, and nobody, including us, can delete it.

## Server logs

The company that hosts this site may keep standard request logs, such as IP address, page and time, for security and to fix problems. We don't use them to track people.

## Your choices

- Use the app without a wallet: you can still enter a position and see your risk.
- Don't use the assistant if you'd rather not send anything to an AI provider.
- Clear this site's data in your browser to remove everything stored there.

## Changes and contact

If this changes, we'll update this page and its date. Questions? Open an issue at [github.com/Diam0naz/liiqline](https://github.com/Diam0naz/liiqline/issues).
