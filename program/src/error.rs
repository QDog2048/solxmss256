use pinocchio::error::ProgramError;

/// Explicit errors; stable codes (`ProgramError::Custom(n)`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum VaultError {
    InvalidInstruction = 1,
    MissingSignature = 2,
    NotWritable = 3,
    WrongOwnerProgram = 4,
    WrongAddress = 5,
    WrongAccountType = 6,
    AlreadyInitialized = 7,
    DuplicateAccount = 8,
    NotVaultOwner = 9,
    BadNonce = 10,
    Expired = 11,
    FeeAboveUserMax = 12,
    FeeAboveCap = 13,
    InvalidPqSignature = 14,
    LeafAlreadyUsed = 15,
    RotationRequired = 16,
    BelowRentExemption = 17,
    ZeroAmount = 18,
    ArithmeticOverflow = 19,
    VaultClosed = 20,
    SameKey = 21,
    StakeActive = 22,
    BufferOutOfRange = 23,
    NotAdmin = 24,
    WrongDestination = 25,
    NotUpgradeAuthority = 26,
    UnsupportedVersion = 27,
    BufferInUse = 28,
    StakeSlotUsed = 29,
    StakeSlotEmpty = 30,
    DepositAboveCap = 31,
    NoRecoveryKey = 32,
    RecoveryPending = 33,
    NoRecoveryPending = 34,
    RecoveryLocked = 35,
}

impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
