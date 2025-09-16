import { describe, expect, it, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface DonationEntry {
  charity: string;
  percent: number;
}

interface ProcessedDonation {
  charity: string;
  amount: number;
}

interface RemittanceRecord {
  sender: string;
  recipient: string;
  amount: number;
  fee: number;
  donations: ProcessedDonation[];
  timestamp: number;
  status: string;
}

interface UserRemittances {
  count: number;
  ids: number[];
}

interface ContractState {
  admin: string;
  paused: boolean;
  adminFeePercent: number;
  totalRemittances: number;
  totalDonations: number;
  contractInitialized: boolean;
  remittanceHistory: Map<number, RemittanceRecord>;
  userRemittances: Map<string, UserRemittances>;
  // Mocked traits state
  balances: Map<string, number>; // For token
  approvedCharities: Set<string>; // For registry
  vaultDeposits: Map<string, number>; // For vault
  logEvents: Array<{sender: string, recipient: string, amount: number, donation: number, charity: string}>; // For logger
}

// Mock contract implementation
class RemittanceManagerMock {
  private state: ContractState = {
    admin: "deployer",
    paused: false,
    adminFeePercent: 1,
    totalRemittances: 0,
    totalDonations: 0,
    contractInitialized: false,
    remittanceHistory: new Map(),
    userRemittances: new Map(),
    balances: new Map([["deployer", 1000000]]),
    approvedCharities: new Set(),
    vaultDeposits: new Map(),
    logEvents: [],
  };

  private MAX_DONATION_SPLITS = 5;
  private MAX_FEE_PERCENT = 10;
  private ERR_INVALID_PERCENTAGE = 400;
  private ERR_NOT_APPROVED_CHARITY = 402;
  private ERR_INSUFFICIENT_BALANCE = 403;
  private ERR_PAUSED = 404;
  private ERR_NOT_ADMIN = 405;
  private ERR_INVALID_FEE = 406;
  private ERR_INVALID_RECIPIENT = 408;
  private ERR_ALREADY_INITIALIZED = 410;
  private ERR_INVALID_AMOUNT = 411;
  private ERR_MAX_DONATIONS_EXCEEDED = 412;

  initializeContract(initialAdmin: string, initialFee: number): ClarityResponse<boolean> {
    if (this.state.contractInitialized) {
      return { ok: false, value: this.ERR_ALREADY_INITIALIZED };
    }
    if (initialFee > this.MAX_FEE_PERCENT) {
      return { ok: false, value: this.ERR_INVALID_FEE };
    }
    this.state.admin = initialAdmin;
    this.state.adminFeePercent = initialFee;
    this.state.contractInitialized = true;
    return { ok: true, value: true };
  }

  sendRemittance(
    caller: string,
    recipient: string,
    amount: number,
    donations: DonationEntry[],
    // Traits are mocked via state
  ): ClarityResponse<number> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (amount <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (recipient === caller) {
      return { ok: false, value: this.ERR_INVALID_RECIPIENT };
    }
    if (donations.length > this.MAX_DONATION_SPLITS) {
      return { ok: false, value: this.ERR_MAX_DONATIONS_EXCEEDED };
    }

    const senderBalance = this.state.balances.get(caller) ?? 0;
    if (senderBalance < amount) {
      return { ok: false, value: this.ERR_INSUFFICIENT_BALANCE };
    }

    let totalDonationPercent = 0;
    for (const entry of donations) {
      if (entry.percent <= 0 || entry.percent > 100) {
        return { ok: false, value: this.ERR_INVALID_PERCENTAGE };
      }
      if (!this.state.approvedCharities.has(entry.charity)) {
        return { ok: false, value: this.ERR_NOT_APPROVED_CHARITY };
      }
      totalDonationPercent += entry.percent;
    }
    if (totalDonationPercent > 100) {
      return { ok: false, value: this.ERR_INVALID_PERCENTAGE };
    }

    const fee = Math.floor((amount * this.state.adminFeePercent) / 100);
    const netAmount = amount - fee;
    const donationTotal = Math.floor((netAmount * totalDonationPercent) / 100);
    const remitAmount = netAmount - donationTotal;
    const remittanceId = this.state.totalRemittances + 1;

    // Transfer fee
    this.state.balances.set(caller, senderBalance - amount);
    this.state.balances.set(this.state.admin, (this.state.balances.get(this.state.admin) ?? 0) + fee);

    // Transfer remittance
    this.state.balances.set(recipient, (this.state.balances.get(recipient) ?? 0) + remitAmount);

    // Process donations
    const processedDonations: ProcessedDonation[] = [];
    for (const entry of donations) {
      const donationAmount = Math.floor((donationTotal * entry.percent) / totalDonationPercent);
      if (donationAmount > 0) {
        this.state.vaultDeposits.set(entry.charity, (this.state.vaultDeposits.get(entry.charity) ?? 0) + donationAmount);
      }
      processedDonations.push({ charity: entry.charity, amount: donationAmount });
    }

    // Log event (mock)
    this.state.logEvents.push({
      sender: caller,
      recipient,
      amount,
      donation: donationTotal,
      charity: donations[0]?.charity ?? "",
    });

    // Update history
    this.state.remittanceHistory.set(remittanceId, {
      sender: caller,
      recipient,
      amount,
      fee,
      donations: processedDonations,
      timestamp: Date.now(),
      status: "completed",
    });

    // Update user remittances
    const userData = this.state.userRemittances.get(caller) ?? { count: 0, ids: [] };
    const newIds = [...userData.ids, remittanceId].slice(-100);
    this.state.userRemittances.set(caller, { count: userData.count + 1, ids: newIds });

    this.state.totalRemittances = remittanceId;
    this.state.totalDonations += donationTotal;

    return { ok: true, value: remittanceId };
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_ADMIN };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_ADMIN };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setAdminFee(caller: string, newFee: number): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_ADMIN };
    }
    if (newFee > this.MAX_FEE_PERCENT) {
      return { ok: false, value: this.ERR_INVALID_FEE };
    }
    this.state.adminFeePercent = newFee;
    return { ok: true, value: true };
  }

  transferAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_ADMIN };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  getRemittanceDetails(remittanceId: number): ClarityResponse<RemittanceRecord | null> {
    return { ok: true, value: this.state.remittanceHistory.get(remittanceId) ?? null };
  }

  getUserRemittances(user: string): ClarityResponse<UserRemittances | null> {
    return { ok: true, value: this.state.userRemittances.get(user) ?? null };
  }

  getTotalRemittances(): ClarityResponse<number> {
    return { ok: true, value: this.state.totalRemittances };
  }

  getTotalDonations(): ClarityResponse<number> {
    return { ok: true, value: this.state.totalDonations };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }

  getAdminFeePercent(): ClarityResponse<number> {
    return { ok: true, value: this.state.adminFeePercent };
  }

  isPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  // Helper methods for testing
  addApprovedCharity(charity: string) {
    this.state.approvedCharities.add(charity);
  }

  setBalance(account: string, balance: number) {
    this.state.balances.set(account, balance);
  }

  getBalance(account: string): ClarityResponse<number> {
    return { ok: true, value: this.state.balances.get(account) ?? 0 };
  }

  getVaultDeposit(charity: string): number {
    return this.state.vaultDeposits.get(charity) ?? 0;
  }

  getLogEvents(): Array<{sender: string, recipient: string, amount: number, donation: number, charity: string}> {
    return this.state.logEvents;
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  user1: "wallet_1",
  user2: "wallet_2",
  charity1: "charity_1",
  charity2: "charity_2",
};

describe("RemittanceManager Contract", () => {
  let contract: RemittanceManagerMock;

  beforeEach(() => {
    contract = new RemittanceManagerMock();
    contract.initializeContract(accounts.deployer, 1);
    contract.setBalance(accounts.user1, 10000);
    contract.addApprovedCharity(accounts.charity1);
    contract.addApprovedCharity(accounts.charity2);
  });

  it("should initialize contract correctly", () => {
    expect(contract.getAdmin()).toEqual({ ok: true, value: accounts.deployer });
    expect(contract.getAdminFeePercent()).toEqual({ ok: true, value: 1 });
  });

  it("should allow sending remittance with donations", () => {
    const donations: DonationEntry[] = [
      { charity: accounts.charity1, percent: 10 },
      { charity: accounts.charity2, percent: 20 },
    ];
    const result = contract.sendRemittance(accounts.user1, accounts.user2, 1000, donations);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);

    expect(contract.getBalance(accounts.user1)).toEqual({ ok: true, value: 9000 }); // Mocked balance update
    expect(contract.getBalance(accounts.user2)).toEqual({ ok: true, value: 693 }); // remitAmount calculation: 1000 - 10 fee - 297 donation
    expect(contract.getVaultDeposit(accounts.charity1)).toBe(99); // Approx
    expect(contract.getVaultDeposit(accounts.charity2)).toBe(198);

    const details = contract.getRemittanceDetails(1);
    expect(details.value).toEqual(expect.objectContaining({
      sender: accounts.user1,
      recipient: accounts.user2,
      amount: 1000,
      fee: 10,
      status: "completed",
    }));

    const logs = contract.getLogEvents();
    expect(logs.length).toBe(1);
    expect(logs[0].donation).toBe(297);
  });

  it("should prevent sending when paused", () => {
    contract.pauseContract(accounts.deployer);
    const result = contract.sendRemittance(accounts.user1, accounts.user2, 1000, []);
    expect(result).toEqual({ ok: false, value: 404 });
  });

  it("should prevent invalid donation percentages", () => {
    const donations: DonationEntry[] = [{ charity: accounts.charity1, percent: 150 }];
    const result = contract.sendRemittance(accounts.user1, accounts.user2, 1000, donations);
    expect(result).toEqual({ ok: false, value: 400 });
  });

  it("should allow admin to change fee", () => {
    const result = contract.setAdminFee(accounts.deployer, 5);
    expect(result).toEqual({ ok: true, value: true });
    expect(contract.getAdminFeePercent()).toEqual({ ok: true, value: 5 });
  });

  it("should prevent non-admin from changing fee", () => {
    const result = contract.setAdminFee(accounts.user1, 5);
    expect(result).toEqual({ ok: false, value: 405 });
  });

  it("should get user remittances", () => {
    contract.sendRemittance(accounts.user1, accounts.user2, 1000, []);
    const userRemits = contract.getUserRemittances(accounts.user1);
    expect(userRemits).toEqual({ ok: true, value: expect.objectContaining({ count: 1, ids: [1] }) });
  });

  it("should get total remittances and donations", () => {
    contract.sendRemittance(accounts.user1, accounts.user2, 1000, [{ charity: accounts.charity1, percent: 10 }]);
    expect(contract.getTotalRemittances()).toEqual({ ok: true, value: 1 });
    expect(contract.getTotalDonations()).toEqual({ ok: true, value: 99 }); // Approx
  });

  it("should prevent sending to self", () => {
    const result = contract.sendRemittance(accounts.user1, accounts.user1, 1000, []);
    expect(result).toEqual({ ok: false, value: 408 });
  });

  it("should prevent exceeding max donations", () => {
    const donations: DonationEntry[] = Array(6).fill({ charity: accounts.charity1, percent: 10 });
    const result = contract.sendRemittance(accounts.user1, accounts.user2, 1000, donations);
    expect(result).toEqual({ ok: false, value: 412 });
  });
});