use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;

declare_id!("75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ");

pub const GAME_SEED: &[u8] = b"game";
pub const MAX_PLAYERS: usize = 32;
pub const SIDE_LONG: u8 = 0;
pub const SIDE_SHORT: u8 = 1;
pub const SIDE_NONE: u8 = 2;

#[ephemeral]
#[program]
pub mod tug_of_market {
    use super::*;

    /// Create the single Game PDA (base layer, once).
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        game.authority = ctx.accounts.authority.key();
        game.round = 0;
        game.state = GameState::Idle as u8;
        msg!("Tug of Market initialized: {}", game.key());
        Ok(())
    }

    /// Start a round (base layer, before delegation).
    /// `start_price_cents` is the SOL/USD price x100 observed by the crank
    /// at round start and recorded onchain for settlement.
    pub fn start_round(
        ctx: Context<StartRound>,
        duration_secs: i64,
        start_price_cents: u64,
    ) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(
            game.state == GameState::Idle as u8 || game.state == GameState::Settled as u8,
            TugError::RoundAlreadyActive
        );
        require!(duration_secs >= 10 && duration_secs <= 3600, TugError::BadDuration);
        let now = Clock::get()?.unix_timestamp;
        game.round += 1;
        game.state = GameState::Active as u8;
        game.starts_at = now;
        game.ends_at = now + duration_secs;
        game.start_price_cents = start_price_cents;
        game.end_price_cents = 0;
        game.rope_position = 0;
        game.pot = 0;
        game.long_taps = 0;
        game.short_taps = 0;
        game.winner_side = SIDE_NONE;
        game.player_count = 0;
        game.players = [PlayerEntry::default(); MAX_PLAYERS];
        msg!(
            "Round {} started, ends {}, start price {} cents",
            game.round,
            game.ends_at,
            start_price_cents
        );
        Ok(())
    }

    /// Delegate the Game PDA to the Ephemeral Rollup (base layer).
    /// Pass the ER validator identity as the first remaining account.
    pub fn delegate_game(ctx: Context<DelegateGame>) -> Result<()> {
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[GAME_SEED],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// One pull of the rope. Runs on the ER: zero fee, instant.
    /// First tap registers the player on `side`; later taps must match.
    pub fn tap(ctx: Context<Tap>, side: u8) -> Result<()> {
        require!(side == SIDE_LONG || side == SIDE_SHORT, TugError::BadSide);
        let game = &mut ctx.accounts.game;
        require!(game.state == GameState::Active as u8, TugError::RoundNotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(now < game.ends_at, TugError::RoundEnded);

        let player_key = ctx.accounts.player.key();
        let mut idx: Option<usize> = None;
        for i in 0..(game.player_count as usize) {
            if game.players[i].wallet == player_key {
                idx = Some(i);
                break;
            }
        }
        let i = match idx {
            Some(i) => {
                require!(game.players[i].side == side, TugError::WrongSide);
                i
            }
            None => {
                require!(
                    (game.player_count as usize) < MAX_PLAYERS,
                    TugError::GameFull
                );
                let i = game.player_count as usize;
                game.players[i] = PlayerEntry {
                    wallet: player_key,
                    taps: 0,
                    side,
                    _pad: [0; 7],
                };
                game.player_count += 1;
                i
            }
        };
        game.players[i].taps += 1;
        game.pot += 1;
        if side == SIDE_LONG {
            game.long_taps += 1;
            game.rope_position -= 1;
        } else {
            game.short_taps += 1;
            game.rope_position += 1;
        }
        Ok(())
    }

    /// Settle the round (on the ER, after the timer ends).
    /// Winning side = SOL price direction over the round; a flat price
    /// falls back to whoever pulled the rope further. The pot is points;
    /// each winning player's share is pot * their_taps / winning_taps,
    /// computed by clients from the committed leaderboard.
    pub fn settle(ctx: Context<Settle>, end_price_cents: u64) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.state == GameState::Active as u8, TugError::RoundNotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= game.ends_at, TugError::RoundNotEnded);
        game.end_price_cents = end_price_cents;
        game.winner_side = if end_price_cents > game.start_price_cents {
            SIDE_LONG
        } else if end_price_cents < game.start_price_cents {
            SIDE_SHORT
        } else if game.rope_position < 0 {
            SIDE_LONG
        } else if game.rope_position > 0 {
            SIDE_SHORT
        } else {
            SIDE_NONE
        };
        game.state = GameState::Settled as u8;
        msg!(
            "Round {} settled: end price {} cents, winner side {}, pot {}",
            game.round,
            end_price_cents,
            game.winner_side,
            game.pot
        );
        Ok(())
    }

    /// Commit ER state back to Solana without undelegating.
    pub fn commit_game(ctx: Context<CommitGame>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit(&[ctx.accounts.game.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Commit and undelegate: final leaderboard lands on Solana,
    /// the Game PDA is back on the base layer ready for the next round.
    pub fn undelegate_game(ctx: Context<CommitGame>) -> Result<()> {
        ctx.accounts.game.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.game.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(init_if_needed, payer = authority, space = 8 + Game::SIZE, seeds = [GAME_SEED], bump)]
    pub game: Account<'info, Game>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StartRound<'info> {
    #[account(mut, seeds = [GAME_SEED], bump, has_one = authority)]
    pub game: Account<'info, Game>,
    pub authority: Signer<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateGame<'info> {
    pub payer: Signer<'info>,
    /// CHECK The Game PDA to delegate
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Tap<'info> {
    #[account(mut, seeds = [GAME_SEED], bump)]
    pub game: Account<'info, Game>,
    pub player: Signer<'info>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [GAME_SEED], bump, has_one = authority)]
    pub game: Account<'info, Game>,
    pub authority: Signer<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitGame<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [GAME_SEED], bump)]
    pub game: Account<'info, Game>,
}

#[account]
pub struct Game {
    pub authority: Pubkey,
    pub round: u64,
    pub state: u8,
    pub starts_at: i64,
    pub ends_at: i64,
    pub start_price_cents: u64,
    pub end_price_cents: u64,
    pub rope_position: i64,
    pub pot: u64,
    pub long_taps: u64,
    pub short_taps: u64,
    pub winner_side: u8,
    pub player_count: u8,
    pub players: [PlayerEntry; MAX_PLAYERS],
}

impl Game {
    pub const SIZE: usize = 32 + 8 + 1 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 1 + 1
        + MAX_PLAYERS * PlayerEntry::SIZE;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct PlayerEntry {
    pub wallet: Pubkey,
    pub taps: u64,
    pub side: u8,
    pub _pad: [u8; 7],
}

impl PlayerEntry {
    pub const SIZE: usize = 32 + 8 + 1 + 7;
}

#[repr(u8)]
pub enum GameState {
    Idle = 0,
    Active = 1,
    Settled = 2,
}

#[error_code]
pub enum TugError {
    #[msg("Round is already active")]
    RoundAlreadyActive,
    #[msg("Round is not active")]
    RoundNotActive,
    #[msg("Round has ended")]
    RoundEnded,
    #[msg("Round has not ended yet")]
    RoundNotEnded,
    #[msg("Invalid side, use 0 = LONG or 1 = SHORT")]
    BadSide,
    #[msg("Player already joined the other side")]
    WrongSide,
    #[msg("Game is full")]
    GameFull,
    #[msg("Duration must be between 10 and 3600 seconds")]
    BadDuration,
}
