//! Account checks, PDAs, lamport movements, data reading.
use crate::error::VaultError;
use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};

pub fn require_signer(a: &AccountView) -> Result<(), VaultError> {
    if a.is_signer() { Ok(()) } else { Err(VaultError::MissingSignature) }
}
pub fn require_writable(a: &AccountView) -> Result<(), VaultError> {
    if a.is_writable() { Ok(()) } else { Err(VaultError::NotWritable) }
}
pub fn require_owned_by(a: &AccountView, program: &Address) -> Result<(), VaultError> {
    if a.owned_by(program) { Ok(()) } else { Err(VaultError::WrongOwnerProgram) }
}
pub fn require_system_program(a: &AccountView) -> Result<(), VaultError> {
    if a.address() == &pinocchio_system::ID { Ok(()) } else { Err(VaultError::WrongAddress) }
}

/// Fails if two accounts in the list share the same address.
pub fn require_distinct(list: &[&Address]) -> Result<(), VaultError> {
    for (i, a) in list.iter().enumerate() {
        for b in list.iter().skip(i + 1) {
            if a == b {
                return Err(VaultError::DuplicateAccount);
            }
        }
    }
    Ok(())
}

/// Recomputes a PDA address with the stored bump and compares it.
pub fn require_pda(a: &AccountView, seeds: &[&[u8]], program_id: &Address) -> Result<(), VaultError> {
    let expected =
        Address::create_program_address(seeds, program_id).map_err(|_| VaultError::WrongAddress)?;
    if a.address() == &expected { Ok(()) } else { Err(VaultError::WrongAddress) }
}

/// Finds the canonical PDA and checks the provided address. Returns the bump.
pub fn find_pda(a: &AccountView, seeds: &[&[u8]], program_id: &Address) -> Result<u8, VaultError> {
    let (expected, bump) = Address::find_program_address(seeds, program_id);
    if a.address() == &expected { Ok(bump) } else { Err(VaultError::WrongAddress) }
}

pub fn rent_minimum(len: usize) -> Result<u64, ProgramError> {
    Rent::get()?.try_minimum_balance(len)
}

/// Creates a PDA account owned by this program, even if a third party
/// pre-funded it to block `CreateAccount`.
pub fn create_pda(
    payer: &AccountView,
    account: &AccountView,
    space: usize,
    program_id: &Address,
    signer_seeds: &[Seed],
) -> ProgramResult {
    let signer = [Signer::from(signer_seeds)];
    let rent = rent_minimum(space)?;
    let current = account.lamports();
    if current == 0 {
        return CreateAccount { from: payer, to: account, lamports: rent, space: space as u64, owner: program_id }
            .invoke_signed(&signer);
    }
    // Pre-funded: only an empty system account is acceptable.
    if !account.owned_by(&pinocchio_system::ID) {
        return Err(VaultError::AlreadyInitialized.into());
    }
    if account.data_len() != 0 {
        return Err(VaultError::AlreadyInitialized.into());
    }
    if current < rent {
        Transfer { from: payer, to: account, lamports: rent - current }.invoke()?;
    }
    Allocate { account, space: space as u64 }.invoke_signed(&signer)?;
    Assign { account, owner: program_id }.invoke_signed(&signer)
}

/// Moves lamports out of an account owned by this program.
/// Re-reads balances at each step: correct even if `from == to`.
pub fn move_lamports(from: &mut AccountView, to: &mut AccountView, amount: u64) -> Result<(), VaultError> {
    if amount == 0 {
        return Ok(());
    }
    let f = from.lamports().checked_sub(amount).ok_or(VaultError::ArithmeticOverflow)?;
    from.set_lamports(f);
    let t = to.lamports().checked_add(amount).ok_or(VaultError::ArithmeticOverflow)?;
    to.set_lamports(t);
    Ok(())
}

/// fee = floor(amount × bps / 10,000), in u128: no overflow possible.
pub fn fee_of(amount: u64, bps: u16) -> Result<u64, VaultError> {
    let f = (amount as u128)
        .checked_mul(bps as u128)
        .ok_or(VaultError::ArithmeticOverflow)?
        / crate::consts::BPS_DENOMINATOR as u128;
    u64::try_from(f).map_err(|_| VaultError::ArithmeticOverflow)
}

/// Sequential reading of instruction data; `finish` rejects trailing bytes.
pub struct Reader<'a> {
    data: &'a [u8],
}
impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data }
    }
    pub fn take(&mut self, n: usize) -> Result<&'a [u8], VaultError> {
        if self.data.len() < n {
            return Err(VaultError::InvalidInstruction);
        }
        let (head, rest) = self.data.split_at(n);
        self.data = rest;
        Ok(head)
    }
    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], VaultError> {
        self.take(N)?.try_into().map_err(|_| VaultError::InvalidInstruction)
    }
    pub fn u16(&mut self) -> Result<u16, VaultError> {
        Ok(u16::from_le_bytes(self.array()?))
    }
    pub fn u64(&mut self) -> Result<u64, VaultError> {
        Ok(u64::from_le_bytes(self.array()?))
    }
    pub fn rest(self) -> &'a [u8] {
        self.data
    }
    pub fn finish(self) -> Result<(), VaultError> {
        if self.data.is_empty() { Ok(()) } else { Err(VaultError::InvalidInstruction) }
    }
}
