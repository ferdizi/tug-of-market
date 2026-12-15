use {
    anchor_lang::{prelude::Pubkey, system_program, Id, InstructionData},
    magicsvm::TransactionTarget,
    solana_address::Address,
    solana_hash::Hash,
    solana_instruction::{AccountMeta, Instruction},
    solana_keypair::Keypair,
    solana_native_token::LAMPORTS_PER_SOL,
    solana_signer::Signer,
    solana_transaction::Transaction,
    test_utils::{
        account_owner, account_u64, as_address, as_pubkey, boot, client_ix,
        delegate_buffer_pda_from_delegated_account_and_owner_program,
        delegation_metadata_pda_from_delegated_account,
        delegation_record_pda_from_delegated_account, is_delegated, program_id_from_idl,
        send_tx, sign_tx, DelegationProgram, MagicProgram, MAGIC_CONTEXT_ID,
    },
    tug_of_market::{self, accounts, instruction, GAME_SEED},
};

// Game account offsets: disc 8 | authority 32 | round 8 | state 1 |
// starts_at 8 | ends_at 8 | start_price 8 | end_price 8 | rope 8 | pot 8
const OFF_ROPE: usize = 81;
const OFF_POT: usize = 89;
const OFF_LONG: usize = 97;
const OFF_SHORT: usize = 105;

fn program_id() -> Pubkey {
    as_pubkey(&program_id_from_idl(env!("CARGO_MANIFEST_DIR"), "tug_of_market.json"))
}

fn ix(data: impl InstructionData, accounts: impl anchor_lang::ToAccountMetas) -> Instruction {
    client_ix(as_address(program_id()), data, accounts)
}

fn signed(payers: &[&Keypair], instruction: Instruction, blockhash: Hash) -> Transaction {
    sign_tx(payers, &[instruction], blockhash)
}

#[test]
fn tug_of_market_local_er_flow() {
    let authority = Keypair::new();
    let mut svm = boot(
        env!("CARGO_MANIFEST_DIR"),
        "tug_of_market",
        as_address(program_id()),
        &authority,
        2 * LAMPORTS_PER_SOL,
    );
    let (game, _) = Pubkey::find_program_address(&[GAME_SEED], &program_id());
    let game_addr = as_address(game);
    let auth = as_pubkey(&authority.pubkey());

    // initialize + start round on base layer
    let tx = signed(&[&authority], ix(instruction::Initialize {},
        accounts::Initialize { game, authority: auth, system_program: system_program::ID }),
        svm.latest_blockhash_for(TransactionTarget::Base));
    send_tx(&mut svm, TransactionTarget::Base, tx, "initialize");

    let tx = signed(&[&authority], ix(
        instruction::StartRound { duration_secs: 3600, start_price_cents: 15000 },
        accounts::StartRound { game, authority: auth }),
        svm.latest_blockhash_for(TransactionTarget::Base));
    send_tx(&mut svm, TransactionTarget::Base, tx, "start_round");

    // delegate Game PDA to the ER
    let mut delegate_ix = ix(instruction::DelegateGame {},
        accounts::DelegateGame {
            payer: auth,
            buffer_pda: delegate_buffer_pda_from_delegated_account_and_owner_program(
                &game, &program_id()),
            delegation_record_pda: delegation_record_pda_from_delegated_account(&game),
            delegation_metadata_pda: delegation_metadata_pda_from_delegated_account(&game),
            pda: game,
            owner_program: program_id(),
            delegation_program: DelegationProgram::id(),
            system_program: system_program::ID,
        });
    delegate_ix.accounts.push(AccountMeta::new_readonly(svm.validator_identity(), false));
    let tx = signed(&[&authority], delegate_ix,
        svm.latest_blockhash_for(TransactionTarget::Base));
    send_tx(&mut svm, TransactionTarget::Base, tx, "delegate_game");
    assert!(is_delegated(&svm, &game_addr));

    // taps on the ER: alice LONG x10, bob SHORT x5 (burner keypairs, no funds)
    let alice = Keypair::new();
    let bob = Keypair::new();
    for i in 0..15 {
        let (kp, side) = if i % 3 == 2 { (&bob, 1u8) } else { (&alice, 0u8) };
        let tx = signed(&[kp], ix(instruction::Tap { side },
            accounts::Tap { game, player: as_pubkey(&kp.pubkey()) }),
            svm.latest_blockhash_for(TransactionTarget::Ephemeral));
        send_tx(&mut svm, TransactionTarget::Ephemeral, tx, "tap (ER)");
    }
    assert_eq!(account_u64(&svm, TransactionTarget::Ephemeral, &game_addr, OFF_POT), 15);
    assert_eq!(account_u64(&svm, TransactionTarget::Ephemeral, &game_addr, OFF_LONG), 10);
    assert_eq!(account_u64(&svm, TransactionTarget::Ephemeral, &game_addr, OFF_SHORT), 5);
    // rope = -5 as i64
    assert_eq!(
        account_u64(&svm, TransactionTarget::Ephemeral, &game_addr, OFF_ROPE),
        (-5i64) as u64
    );

    // commit, then undelegate: final state lands on base layer
    let commit_accounts = accounts::CommitGame {
        payer: auth,
        game,
        magic_program: MagicProgram::id(),
        magic_context: MAGIC_CONTEXT_ID,
    };
    let tx = signed(&[&authority], ix(instruction::CommitGame {}, commit_accounts.clone()),
        svm.latest_blockhash_for(TransactionTarget::Ephemeral));
    send_tx(&mut svm, TransactionTarget::Ephemeral, tx, "commit_game");
    assert_eq!(account_u64(&svm, TransactionTarget::Base, &game_addr, OFF_POT), 15);
    assert!(is_delegated(&svm, &game_addr));

    let tx = signed(&[&authority], ix(instruction::UndelegateGame {}, commit_accounts),
        svm.latest_blockhash_for(TransactionTarget::Ephemeral));
    send_tx(&mut svm, TransactionTarget::Ephemeral, tx, "undelegate_game");
    assert_eq!(account_u64(&svm, TransactionTarget::Base, &game_addr, OFF_POT), 15);
    assert_eq!(account_owner(&svm, TransactionTarget::Base, &game_addr),
               as_address(program_id()));
    println!("TUG_OF_MARKET_MAGICSVM_OK pot=15 long=10 short=5 rope=-5");
}
