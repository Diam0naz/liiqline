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

    /// Create a pm-AMM market whose resolution authority is this program's PDA.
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
        let seeds: &[&[u8]] = &[b"authority", &[ctx.bumps.authority]];

        invoke(
            &system_transfer(a.payer.key(), a.authority.key(), RENT_FLOAT),
            &[a.payer.to_account_info(), a.authority.to_account_info()],
        )?;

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
                a.authority.to_account_info(),
                a.market.to_account_info(),
                a.collateral_mint.to_account_info(),
                a.yes_mint.to_account_info(),
                a.no_mint.to_account_info(),
                a.vault.to_account_info(),
                a.yes_metadata.to_account_info(),
                a.no_metadata.to_account_info(),
                a.token_metadata_program.to_account_info(),
                a.system_program.to_account_info(),
                a.token_program.to_account_info(),
                a.rent.to_account_info(),
                a.pm_amm.to_account_info(),
            ],
            &[seeds],
        )?;

        let left = a.authority.lamports();
        if left > 0 {
            invoke_signed(
                &system_transfer(a.authority.key(), a.payer.key(), left),
                &[a.authority.to_account_info(), a.payer.to_account_info()],
                &[seeds],
            )?;
        }

        let start_ts = Clock::get()?.unix_timestamp;
        let crash = &mut ctx.accounts.crash;
        crash.market = ctx.accounts.market.key();
        crash.creator = ctx.accounts.payer.key();
        crash.strike_e8 = strike_e8;
        crash.start_ts = start_ts;
        crash.end_ts = end_ts;
        crash.touched = false;
        Ok(())
    }

    /// Anyone may prove a touch with a fully verified Pyth price published inside the window.
    pub fn record_touch(ctx: Context<RecordTouch>) -> Result<()> {
        let update = &ctx.accounts.price_update;
        require!(update.verification_level == VerificationLevel::Full, LiqlineError::BadPrice);
        let msg = &update.price_message;
        require!(msg.feed_id == SOL_USD, LiqlineError::BadPrice);
        let crash = &mut ctx.accounts.crash;
        require!(
            msg.publish_time >= crash.start_ts && msg.publish_time <= crash.end_ts,
            LiqlineError::OutsideWindow
        );
        let price = price_e8(msg.price, msg.exponent)?;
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
}

/// Pyth price -> 8 decimals, rounded up so rounding can never create a touch.
fn price_e8(price: i64, exponent: i32) -> Result<u128> {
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
    /// SOL/USD strike, 8 decimals.
    pub strike_e8: u64,
    pub start_ts: i64,
    pub end_ts: i64,
    pub touched: bool,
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
    #[msg("Price is not a fully verified SOL/USD price")]
    BadPrice,
    #[msg("Price was published outside the market window")]
    OutsideWindow,
    #[msg("Price is above the strike")]
    NotTouched,
    #[msg("Wrong token account")]
    BadTokenAccount,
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
    fn feed_id_matches_pyth() {
        let hex: String = SOL_USD.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d");
    }
}
