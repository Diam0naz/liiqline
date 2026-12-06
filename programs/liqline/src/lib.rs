use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
};

use pyth_solana_receiver_sdk::price_update::{PriceUpdateV2, VerificationLevel};

declare_id!("A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk");

pub const PM_AMM: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const METAPLEX: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
pub const SPL_TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const INIT_MARKET: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const RESOLVE_MARKET: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];
const SWAP: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM_WINNINGS: [u8; 8] = [161, 215, 24, 59, 14, 236, 242, 221];
const USDC_TO_YES: u8 = 0; // pm-AMM SwapDirection::UsdcToYes
const DAY_SECS: i64 = 86_400;
/// Only this key may create markets. Devnet keeper; must be replaced before a mainnet build.
pub const ADMIN: Pubkey = pubkey!("5WJJj25oZ6H2Xjf5c3JDDyVSnLuAMWhEmoF9JUuDdLW8");
/// Pyth SOL/USD.
pub const SOL_USD: [u8; 32] = [
    0xef, 0x0d, 0x8b, 0x6f, 0xda, 0x2c, 0xeb, 0xa4, 0x1d, 0xa1, 0x5d, 0x40, 0x95, 0xd1, 0xda, 0x39,
    0x2a, 0x0d, 0x2f, 0x8e, 0xd0, 0xc6, 0xc7, 0xbc, 0x0f, 0x4c, 0xfa, 0xc8, 0xc2, 0x80, 0xb5, 0x6d,
];
/// Time after expiry for late proof of a touch, before anyone can settle.
pub const GRACE_SECS: i64 = 300;
/// Lent to the authority PDA to pay rent; whatever is left is returned in the same instruction.
const RENT_FLOAT: u64 = 60_000_000;

#[program]
pub mod liqline {
    use super::*;

    /// Create a SOL/USD pm-AMM market whose resolution authority is this program's PDA.
    pub fn create_market(
        ctx: Context<CreateMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
        strike_e8: u64,
    ) -> Result<()> {
        require!(strike_e8 > 0, LiqlineError::InvalidStrike);
        let a = &ctx.accounts;
        launch(
            Launch {
                payer: a.payer.to_account_info(),
                authority: a.authority.to_account_info(),
                market: a.market.to_account_info(),
                collateral_mint: a.collateral_mint.to_account_info(),
                yes_mint: a.yes_mint.to_account_info(),
                no_mint: a.no_mint.to_account_info(),
                vault: a.vault.to_account_info(),
                yes_metadata: a.yes_metadata.to_account_info(),
                no_metadata: a.no_metadata.to_account_info(),
                token_metadata_program: a.token_metadata_program.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: a.token_program.to_account_info(),
                rent: a.rent.to_account_info(),
                pm_amm: a.pm_amm.to_account_info(),
            },
            ctx.bumps.authority,
            market_id,
            end_ts,
            name,
            initial_price_bps,
        )?;
        let (market, payer) = (a.market.key(), a.payer.key());
        start_crash(&mut ctx.accounts.crash, market, payer, strike_e8, end_ts)
    }

    /// Create a market on another Pyth feed (a tokenized stock, say). The feed is fixed for the market's life:
    /// its record can only be made here, in the same instruction that creates the market.
    pub fn create_feed_market(
        ctx: Context<CreateFeedMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
        strike_e8: u64,
        feed_id: [u8; 32],
    ) -> Result<()> {
        require!(strike_e8 > 0, LiqlineError::InvalidStrike);
        require!(feed_id != SOL_USD && feed_id != [0u8; 32], LiqlineError::BadFeed);
        let a = &ctx.accounts;
        launch(
            Launch {
                payer: a.payer.to_account_info(),
                authority: a.authority.to_account_info(),
                market: a.market.to_account_info(),
                collateral_mint: a.collateral_mint.to_account_info(),
                yes_mint: a.yes_mint.to_account_info(),
                no_mint: a.no_mint.to_account_info(),
                vault: a.vault.to_account_info(),
                yes_metadata: a.yes_metadata.to_account_info(),
                no_metadata: a.no_metadata.to_account_info(),
                token_metadata_program: a.token_metadata_program.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: a.token_program.to_account_info(),
                rent: a.rent.to_account_info(),
                pm_amm: a.pm_amm.to_account_info(),
            },
            ctx.bumps.authority,
            market_id,
            end_ts,
            name,
            initial_price_bps,
        )?;
        let (market, payer) = (a.market.key(), a.payer.key());
        let feed = &mut ctx.accounts.feed;
        feed.market = market;
        feed.feed_id = feed_id;
        start_crash(&mut ctx.accounts.crash, market, payer, strike_e8, end_ts)
    }

    /// Anyone may prove a touch with a fully verified Pyth price from the market's own feed, published inside
    /// the window. A market with no feed record is a SOL/USD market. On any other feed the whole confidence
    /// band must be at or below the strike, so one thin print in a quiet market can't settle it.
    pub fn record_touch(ctx: Context<RecordTouch>) -> Result<()> {
        let update = &ctx.accounts.price_update;
        require!(update.verification_level == VerificationLevel::Full, LiqlineError::BadPrice);
        let msg = &update.price_message;
        let feed = &ctx.accounts.feed;
        let own_feed = if *feed.owner == crate::ID {
            Some(MarketFeed::try_deserialize(&mut &feed.try_borrow_data()?[..])?.feed_id)
        } else {
            None
        };
        require!(msg.feed_id == own_feed.unwrap_or(SOL_USD), LiqlineError::BadPrice);
        let crash = &mut ctx.accounts.crash;
        require!(
            msg.publish_time >= crash.start_ts && msg.publish_time <= crash.end_ts,
            LiqlineError::OutsideWindow
        );
        let high = if own_feed.is_some() { msg.price as i128 + msg.conf as i128 } else { msg.price as i128 };
        let price = price_e8(high, msg.exponent)?;
        require!(price <= crash.strike_e8 as u128, LiqlineError::NotTouched);
        crash.touched = true;
        Ok(())
    }

    /// Anyone may call; the program's fees can only go to ADMIN's token account.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>) -> Result<()> {
        let a = &ctx.accounts;
        let amount = {
            let d = a.from.try_borrow_data()?;
            require!(d.len() >= 72, LiqlineError::BadTokenAccount);
            u64::from_le_bytes(d[64..72].try_into().unwrap())
        };
        let mut data = vec![3u8]; // SPL Token Transfer
        data.extend_from_slice(&amount.to_le_bytes());
        invoke_signed(
            &Instruction {
                program_id: SPL_TOKEN,
                accounts: vec![
                    AccountMeta::new(a.from.key(), false),
                    AccountMeta::new(a.to.key(), false),
                    AccountMeta::new_readonly(a.authority.key(), true),
                ],
                data,
            },
            &[
                a.from.to_account_info(),
                a.to.to_account_info(),
                a.authority.to_account_info(),
                a.token_program.to_account_info(),
            ],
            &[&[b"authority", &[ctx.bumps.authority]]],
        )?;
        Ok(())
    }

    /// Anyone may call after expiry plus the grace period. The outcome comes only from stored state.
    pub fn resolve(ctx: Context<Resolve>) -> Result<()> {
        let crash = &ctx.accounts.crash;
        require!(Clock::get()?.unix_timestamp > crash.end_ts + GRACE_SECS, LiqlineError::NotExpired);
        let mut data = RESOLVE_MARKET.to_vec();
        data.push(if crash.touched { 0 } else { 1 }); // Side::Yes = 0, Side::No = 1
        let ix = Instruction {
            program_id: PM_AMM,
            accounts: vec![
                AccountMeta::new_readonly(ctx.accounts.authority.key(), true),
                AccountMeta::new(ctx.accounts.market.key(), false),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                ctx.accounts.authority.to_account_info(),
                ctx.accounts.market.to_account_info(),
                ctx.accounts.pm_amm.to_account_info(),
            ],
            &[&[b"authority", &[ctx.bumps.authority]]],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ cover vault
    //
    // A vault lets an assistant buy crash cover for its owner without ever being able to take the owner's money.
    // The vault PDA owns its token accounts. The owner deposits with a plain SPL transfer, and can withdraw
    // anything at any time or switch the assistant off. The assistant's key can do one thing: buy YES in an
    // open, untouched Liqline market, with the vault's own USDC, into the vault's own YES account, within the
    // owner's rules: most per buy, most per day, highest average price per share, and an end date.

    /// The owner opens a vault and sets the assistant's rules.
    pub fn open_vault(ctx: Context<OpenVault>, rules: VaultRules) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.owner = ctx.accounts.owner.key();
        v.bump = ctx.bumps.vault;
        v.day = 0;
        v.spent_today = 0;
        apply_rules(v, rules)
    }

    /// The owner changes the rules. Pass the default agent key to switch the assistant off.
    pub fn set_rules(ctx: Context<OwnerOnly>, rules: VaultRules) -> Result<()> {
        apply_rules(&mut ctx.accounts.vault, rules)
    }

    /// The owner switches the assistant off at once. Nothing else changes; the money stays in the vault.
    pub fn stop_agent(ctx: Context<OwnerOnly>) -> Result<()> {
        ctx.accounts.vault.agent = Pubkey::default();
        Ok(())
    }

    /// The assistant buys YES for the owner. Every rule is checked here, and the shares stay in the vault.
    pub fn agent_buy(ctx: Context<AgentBuy>, amount_in: u64, min_output: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = &ctx.accounts;
        let v = &a.vault;
        require!(v.agent != Pubkey::default() && a.agent.key() == v.agent, LiqlineError::NotAgent);
        require!(now < v.expires_ts, LiqlineError::VaultExpired);
        require!(!a.crash.touched && now < a.crash.end_ts, LiqlineError::MarketClosed);
        require!(amount_in > 0 && amount_in <= v.max_per_buy, LiqlineError::OverPerBuy);
        let day = now.div_euclid(DAY_SECS);
        let spent = if day == v.day { v.spent_today } else { 0 };
        let spent = spent.checked_add(amount_in).ok_or(LiqlineError::OverPerDay)?;
        require!(spent <= v.max_per_day, LiqlineError::OverPerDay);
        let vault_key = v.key();
        require!(token_field(&a.vault_yes, 32)? == vault_key && token_field(&a.vault_yes, 0)? == a.yes_mint.key(), LiqlineError::BadTokenAccount);

        let before = token_amount(&a.vault_yes)?;
        let mut data = SWAP.to_vec();
        data.push(USDC_TO_YES);
        data.extend_from_slice(&amount_in.to_le_bytes());
        data.extend_from_slice(&min_output.to_le_bytes());
        let ix = Instruction {
            program_id: PM_AMM,
            accounts: vec![
                AccountMeta::new(vault_key, true),
                AccountMeta::new(a.market.key(), false),
                AccountMeta::new_readonly(a.collateral_mint.key(), false),
                AccountMeta::new(a.yes_mint.key(), false),
                AccountMeta::new(a.no_mint.key(), false),
                AccountMeta::new(a.pool_vault.key(), false),
                AccountMeta::new(a.vault_usdc.key(), false),
                AccountMeta::new(a.vault_yes.key(), false),
                AccountMeta::new(a.vault_no.key(), false),
                AccountMeta::new(a.dao_usdc.key(), false),
                AccountMeta::new(a.creator_usdc.key(), false),
                AccountMeta::new_readonly(a.token_program.key(), false),
            ],
            data,
        };
        let owner = v.owner;
        invoke_signed(
            &ix,
            &[
                a.vault.to_account_info(), a.market.to_account_info(), a.collateral_mint.to_account_info(),
                a.yes_mint.to_account_info(), a.no_mint.to_account_info(), a.pool_vault.to_account_info(),
                a.vault_usdc.to_account_info(), a.vault_yes.to_account_info(), a.vault_no.to_account_info(),
                a.dao_usdc.to_account_info(), a.creator_usdc.to_account_info(), a.token_program.to_account_info(),
                a.pm_amm.to_account_info(),
            ],
            &[&[b"vault", owner.as_ref(), &[v.bump]]],
        )?;
        let received = token_amount(&a.vault_yes)?.checked_sub(before).ok_or(LiqlineError::BadTokenAccount)?;
        // Average price per share, fee included, must not exceed the owner's limit: amount_in / received <= bps / 10_000.
        require!(
            received > 0 && (amount_in as u128) * 10_000 <= (v.max_price_bps as u128) * (received as u128),
            LiqlineError::PriceTooHigh
        );
        let v = &mut ctx.accounts.vault;
        v.day = day;
        v.spent_today = spent;
        msg!("agent_buy: {} USDC in, {} YES to the vault, {} spent today", amount_in, received, spent);
        Ok(())
    }

    /// The owner takes tokens out of the vault, to any account. 0 means everything in that account.
    pub fn vault_withdraw(ctx: Context<VaultWithdraw>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        require!(token_field(&a.from, 32)? == a.vault.key(), LiqlineError::BadTokenAccount);
        let amount = if amount == 0 { token_amount(&a.from)? } else { amount };
        let mut data = vec![3u8]; // SPL Token Transfer
        data.extend_from_slice(&amount.to_le_bytes());
        let owner = a.vault.owner;
        invoke_signed(
            &Instruction {
                program_id: SPL_TOKEN,
                accounts: vec![
                    AccountMeta::new(a.from.key(), false),
                    AccountMeta::new(a.to.key(), false),
                    AccountMeta::new_readonly(a.vault.key(), true),
                ],
                data,
            },
            &[a.from.to_account_info(), a.to.to_account_info(), a.vault.to_account_info(), a.token_program.to_account_info()],
            &[&[b"vault", owner.as_ref(), &[a.vault.bump]]],
        )?;
        Ok(())
    }

    /// Anyone may claim a settled market's winnings for a vault. They can only go into the vault's own USDC account.
    pub fn vault_claim(ctx: Context<VaultClaim>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        let vault_key = a.vault.key();
        require!(token_field(&a.vault_usdc, 32)? == vault_key, LiqlineError::BadTokenAccount);
        let mut data = CLAIM_WINNINGS.to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        let ix = Instruction {
            program_id: PM_AMM,
            accounts: vec![
                AccountMeta::new(vault_key, true),
                AccountMeta::new_readonly(a.market.key(), false),
                AccountMeta::new_readonly(a.collateral_mint.key(), false),
                AccountMeta::new(a.yes_mint.key(), false),
                AccountMeta::new(a.no_mint.key(), false),
                AccountMeta::new(a.pool_vault.key(), false),
                AccountMeta::new(a.vault_yes.key(), false),
                AccountMeta::new(a.vault_no.key(), false),
                AccountMeta::new(a.vault_usdc.key(), false),
                AccountMeta::new_readonly(a.token_program.key(), false),
            ],
            data,
        };
        let owner = a.vault.owner;
        invoke_signed(
            &ix,
            &[
                a.vault.to_account_info(), a.market.to_account_info(), a.collateral_mint.to_account_info(),
                a.yes_mint.to_account_info(), a.no_mint.to_account_info(), a.pool_vault.to_account_info(),
                a.vault_yes.to_account_info(), a.vault_no.to_account_info(), a.vault_usdc.to_account_info(),
                a.token_program.to_account_info(), a.pm_amm.to_account_info(),
            ],
            &[&[b"vault", owner.as_ref(), &[a.vault.bump]]],
        )?;
        Ok(())
    }
}

fn apply_rules(v: &mut CoverVault, r: VaultRules) -> Result<()> {
    require!(r.max_price_bps > 0 && r.max_price_bps <= 10_000, LiqlineError::BadRules);
    require!(r.max_per_buy <= r.max_per_day, LiqlineError::BadRules);
    require!(r.agent == Pubkey::default() || r.expires_ts > Clock::get()?.unix_timestamp, LiqlineError::BadRules);
    v.agent = r.agent;
    v.max_per_buy = r.max_per_buy;
    v.max_per_day = r.max_per_day;
    v.max_price_bps = r.max_price_bps;
    v.expires_ts = r.expires_ts;
    Ok(())
}

/// A 32-byte field of an SPL token account: 0 = mint, 32 = owner.
fn token_field(acc: &AccountInfo, at: usize) -> Result<Pubkey> {
    require!(*acc.owner == SPL_TOKEN, LiqlineError::BadTokenAccount);
    let d = acc.try_borrow_data()?;
    let bytes: [u8; 32] = d.get(at..at + 32).ok_or(LiqlineError::BadTokenAccount)?.try_into().unwrap();
    Ok(Pubkey::new_from_array(bytes))
}

fn token_amount(acc: &AccountInfo) -> Result<u64> {
    require!(*acc.owner == SPL_TOKEN, LiqlineError::BadTokenAccount);
    let d = acc.try_borrow_data()?;
    Ok(u64::from_le_bytes(d.get(64..72).ok_or(LiqlineError::BadTokenAccount)?.try_into().unwrap()))
}

/// The accounts pm-AMM's initialize_market needs, shared by both ways of creating a market.
struct Launch<'info> {
    payer: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    market: AccountInfo<'info>,
    collateral_mint: AccountInfo<'info>,
    yes_mint: AccountInfo<'info>,
    no_mint: AccountInfo<'info>,
    vault: AccountInfo<'info>,
    yes_metadata: AccountInfo<'info>,
    no_metadata: AccountInfo<'info>,
    token_metadata_program: AccountInfo<'info>,
    system_program: AccountInfo<'info>,
    token_program: AccountInfo<'info>,
    rent: AccountInfo<'info>,
    pm_amm: AccountInfo<'info>,
}

/// Create the pm-AMM market with the authority PDA as its resolver. The PDA borrows rent from the payer
/// and hands back whatever is left in the same instruction.
fn launch(a: Launch, authority_bump: u8, market_id: u64, end_ts: i64, name: String, initial_price_bps: u16) -> Result<()> {
    let seeds: &[&[u8]] = &[b"authority", &[authority_bump]];
    invoke(&system_transfer(a.payer.key(), a.authority.key(), RENT_FLOAT), &[a.payer.clone(), a.authority.clone()])?;

    let mut data = INIT_MARKET.to_vec();
    market_id.serialize(&mut data)?;
    end_ts.serialize(&mut data)?;
    name.serialize(&mut data)?;
    initial_price_bps.serialize(&mut data)?;
    let ix = Instruction {
        program_id: PM_AMM,
        accounts: vec![
            AccountMeta::new(a.authority.key(), true),
            AccountMeta::new(a.market.key(), false),
            AccountMeta::new_readonly(a.collateral_mint.key(), false),
            AccountMeta::new(a.yes_mint.key(), false),
            AccountMeta::new(a.no_mint.key(), false),
            AccountMeta::new(a.vault.key(), false),
            AccountMeta::new(a.yes_metadata.key(), false),
            AccountMeta::new(a.no_metadata.key(), false),
            AccountMeta::new_readonly(a.token_metadata_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
            AccountMeta::new_readonly(a.rent.key(), false),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[
            a.authority.clone(),
            a.market.clone(),
            a.collateral_mint.clone(),
            a.yes_mint.clone(),
            a.no_mint.clone(),
            a.vault.clone(),
            a.yes_metadata.clone(),
            a.no_metadata.clone(),
            a.token_metadata_program.clone(),
            a.system_program.clone(),
            a.token_program.clone(),
            a.rent.clone(),
            a.pm_amm.clone(),
        ],
        &[seeds],
    )?;

    let left = a.authority.lamports();
    if left > 0 {
        invoke_signed(&system_transfer(a.authority.key(), a.payer.key(), left), &[a.authority, a.payer], &[seeds])?;
    }
    Ok(())
}

fn start_crash(crash: &mut CrashMarket, market: Pubkey, creator: Pubkey, strike_e8: u64, end_ts: i64) -> Result<()> {
    crash.market = market;
    crash.creator = creator;
    crash.strike_e8 = strike_e8;
    crash.start_ts = Clock::get()?.unix_timestamp;
    crash.end_ts = end_ts;
    crash.touched = false;
    Ok(())
}

/// Pyth price -> 8 decimals, rounded up so rounding can never create a touch.
fn price_e8(price: i128, exponent: i32) -> Result<u128> {
    require!(price > 0 && (-18..=0).contains(&exponent), LiqlineError::BadPrice);
    let p = price as u128;
    let shift = exponent + 8;
    Ok(if shift >= 0 {
        p * 10u128.pow(shift as u32)
    } else {
        p.div_ceil(10u128.pow((-shift) as u32))
    })
}

fn system_transfer(from: Pubkey, to: Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec(); // SystemInstruction::Transfer
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: anchor_lang::system_program::ID,
        accounts: vec![AccountMeta::new(from, true), AccountMeta::new(to, false)],
        data,
    }
}

#[account]
#[derive(InitSpace)]
pub struct CrashMarket {
    pub market: Pubkey,
    pub creator: Pubkey,
    /// Strike in USD, 8 decimals: SOL/USD, or the market's own feed when it has a MarketFeed.
    pub strike_e8: u64,
    pub start_ts: i64,
    pub end_ts: i64,
    pub touched: bool,
}

/// The Pyth feed a non-SOL market settles from. Made only by create_feed_market, with the market.
#[account]
#[derive(InitSpace)]
pub struct MarketFeed {
    pub market: Pubkey,
    pub feed_id: [u8; 32],
}

/// The assistant's rules, set by the vault's owner. Amounts in raw USDC (6 decimals).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct VaultRules {
    /// The key allowed to buy; the default key means nobody.
    pub agent: Pubkey,
    pub max_per_buy: u64,
    pub max_per_day: u64,
    /// Highest average price per YES share, fee included, in basis points of 1 USDC.
    pub max_price_bps: u16,
    pub expires_ts: i64,
}

#[account]
#[derive(InitSpace)]
pub struct CoverVault {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub max_per_buy: u64,
    pub max_per_day: u64,
    pub max_price_bps: u16,
    pub expires_ts: i64,
    /// UTC day (unix time / 86400) that `spent_today` counts.
    pub day: i64,
    pub spent_today: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct OpenVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(init, payer = owner, space = 8 + CoverVault::INIT_SPACE, seeds = [b"vault", owner.key().as_ref()], bump)]
    pub vault: Account<'info, CoverVault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner, seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, CoverVault>,
}

#[derive(Accounts)]
pub struct AgentBuy<'info> {
    pub agent: Signer<'info>,
    #[account(mut, seeds = [b"vault", vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, CoverVault>,
    /// Only Liqline's own markets: a market the assistant created itself is not one of these.
    #[account(has_one = market, seeds = [b"crash", market.key().as_ref()], bump)]
    pub crash: Account<'info, CrashMarket>,
    /// CHECK: bound to `crash`; checked by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: the market's USDC vault; checked by pm-AMM.
    #[account(mut)]
    pub pool_vault: UncheckedAccount<'info>,
    /// CHECK: pm-AMM requires it to belong to the signer, which is the vault.
    #[account(mut)]
    pub vault_usdc: UncheckedAccount<'info>,
    /// CHECK: owner and mint checked in the instruction.
    #[account(mut)]
    pub vault_yes: UncheckedAccount<'info>,
    /// CHECK: pm-AMM requires it to belong to the signer, which is the vault.
    #[account(mut)]
    pub vault_no: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub dao_usdc: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub creator_usdc: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = PM_AMM)]
    pub pm_amm: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct VaultWithdraw<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner, seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, CoverVault>,
    /// CHECK: a token account the vault owns (checked in the instruction).
    #[account(mut)]
    pub from: UncheckedAccount<'info>,
    /// CHECK: any token account the owner chooses; SPL Token checks the mint matches.
    #[account(mut, owner = SPL_TOKEN)]
    pub to: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct VaultClaim<'info> {
    /// Writable because pm-AMM's claim takes its signer as writable.
    #[account(mut, seeds = [b"vault", vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, CoverVault>,
    /// CHECK: checked by pm-AMM.
    pub market: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: the market's USDC vault; checked by pm-AMM.
    #[account(mut)]
    pub pool_vault: UncheckedAccount<'info>,
    /// CHECK: pm-AMM requires it to belong to the signer, which is the vault.
    #[account(mut)]
    pub vault_yes: UncheckedAccount<'info>,
    /// CHECK: pm-AMM requires it to belong to the signer, which is the vault.
    #[account(mut)]
    pub vault_no: UncheckedAccount<'info>,
    /// CHECK: owner checked in the instruction: winnings only go to the vault.
    #[account(mut)]
    pub vault_usdc: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = PM_AMM)]
    pub pm_amm: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(mut, address = ADMIN @ LiqlineError::NotAdmin)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + CrashMarket::INIT_SPACE, seeds = [b"crash", market.key().as_ref()], bump)]
    pub crash: Account<'info, CrashMarket>,
    /// CHECK: data-less PDA that owns every Liqline market.
    #[account(mut, seeds = [b"authority"], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: created and checked by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: checked by Metaplex.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: checked by Metaplex.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = METAPLEX)]
    pub token_metadata_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = PM_AMM)]
    pub pm_amm: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct CreateFeedMarket<'info> {
    #[account(mut, address = ADMIN @ LiqlineError::NotAdmin)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + CrashMarket::INIT_SPACE, seeds = [b"crash", market.key().as_ref()], bump)]
    pub crash: Account<'info, CrashMarket>,
    /// CHECK: data-less PDA that owns every Liqline market.
    #[account(mut, seeds = [b"authority"], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: created and checked by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: checked by pm-AMM.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: checked by Metaplex.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: checked by Metaplex.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = METAPLEX)]
    pub token_metadata_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = PM_AMM)]
    pub pm_amm: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + MarketFeed::INIT_SPACE, seeds = [b"feed", market.key().as_ref()], bump)]
    pub feed: Account<'info, MarketFeed>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    #[account(has_one = market, seeds = [b"crash", market.key().as_ref()], bump)]
    pub crash: Account<'info, CrashMarket>,
    /// CHECK: data-less PDA that owns every Liqline market.
    #[account(seeds = [b"authority"], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: bound to `crash`; checked by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = PM_AMM)]
    pub pm_amm: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct RecordTouch<'info> {
    #[account(mut)]
    pub crash: Account<'info, CrashMarket>,
    /// Anchor checks this is owned by the Pyth receiver program.
    pub price_update: Box<Account<'info, PriceUpdateV2>>,
    /// CHECK: this market's feed record. Only this program can create an account at this address, and only
    /// with the market, so it is genuine if the program owns it; if it is empty the market is SOL/USD.
    #[account(seeds = [b"feed", crash.market.as_ref()], bump)]
    pub feed: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    /// CHECK: data-less PDA that owns every Liqline market.
    #[account(seeds = [b"authority"], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: SPL Token requires it to belong to `authority`, which signs.
    #[account(mut, owner = SPL_TOKEN)]
    pub from: UncheckedAccount<'info>,
    /// CHECK: token account; its owner field (bytes 32..64) must be ADMIN.
    #[account(mut, owner = SPL_TOKEN, constraint = to.try_borrow_data()?.get(32..64) == Some(ADMIN.as_ref()) @ LiqlineError::BadTokenAccount)]
    pub to: UncheckedAccount<'info>,
    /// CHECK: fixed address.
    #[account(address = SPL_TOKEN)]
    pub token_program: UncheckedAccount<'info>,
}

#[error_code]
pub enum LiqlineError {
    #[msg("Strike must be above zero")]
    InvalidStrike,
    #[msg("Market has not expired yet")]
    NotExpired,
    #[msg("Only the admin can create markets")]
    NotAdmin,
    #[msg("Price is not a fully verified price from this market's Pyth feed")]
    BadPrice,
    #[msg("Price was published outside the market window")]
    OutsideWindow,
    #[msg("Price is above the strike")]
    NotTouched,
    #[msg("Wrong token account")]
    BadTokenAccount,
    #[msg("This key is not the vault's assistant")]
    NotAgent,
    #[msg("The vault's permission has expired")]
    VaultExpired,
    #[msg("This market is not open for cover: it ended or the crash is already proven")]
    MarketClosed,
    #[msg("Over the most the assistant may spend in one buy")]
    OverPerBuy,
    #[msg("Over the most the assistant may spend today")]
    OverPerDay,
    #[msg("The average price per share is over the owner's limit")]
    PriceTooHigh,
    #[msg("Rules must have a price limit of 1 to 10,000 bps, a per-buy limit no larger than the daily one, and an end date in the future")]
    BadRules,
    #[msg("A feed market needs a Pyth feed other than SOL/USD")]
    BadFeed,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scales_to_e8() {
        assert_eq!(price_e8(6_825_041_990, -8).unwrap(), 6_825_041_990);
        assert_eq!(price_e8(68, 0).unwrap(), 6_800_000_000);
        assert_eq!(price_e8(6_825_041_990_01, -10).unwrap(), 6_825_041_991); // rounds up
    }
    #[test]
    fn rejects_bad_prices() {
        assert!(price_e8(0, -8).is_err());
        assert!(price_e8(-1, -8).is_err());
        assert!(price_e8(1, 1).is_err());
        assert!(price_e8(1, -19).is_err());
    }
    #[test]
    fn price_plus_confidence_is_scaled_whole() {
        // 175.00 with a 0.40 band at expo -8: the band's top, 175.40, is what a feed market compares.
        let (price, conf): (i64, u64) = (17_500_000_000, 40_000_000);
        assert_eq!(price_e8(price as i128 + conf as i128, -8).unwrap(), 17_540_000_000);
        assert_eq!(price_e8(i64::MAX as i128 + u64::MAX as i128, -8).unwrap(), i64::MAX as u128 + u64::MAX as u128);
    }
    #[test]
    fn feed_id_matches_pyth() {
        let hex: String = SOL_USD.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d");
    }
}
