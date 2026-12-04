use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
};

declare_id!("A6rdknGB7Xi6DyvtHJXkYttexem7JPturzeW5g82b8Dk");

pub const PM_AMM: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const METAPLEX: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
pub const SPL_TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const INIT_MARKET: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const RESOLVE_MARKET: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];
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

    /// Anyone may call after expiry. The outcome comes only from stored state.
    pub fn resolve(ctx: Context<Resolve>) -> Result<()> {
        let crash = &ctx.accounts.crash;
        require!(Clock::get()?.unix_timestamp > crash.end_ts, LiqlineError::NotExpired);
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
    #[account(mut)]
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

#[error_code]
pub enum LiqlineError {
    #[msg("Strike must be above zero")]
    InvalidStrike,
    #[msg("Market has not expired yet")]
    NotExpired,
}
