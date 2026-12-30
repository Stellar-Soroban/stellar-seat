use super::{TicketAuctionContract, TicketAuctionContractClient};
use soroban_sdk::{symbol_short, testutils::Address as _, token, Address, Env, Symbol};

const AUCTION_ID: Symbol = symbol_short!("AU1");
const TICKETS: i128 = 20_000_000; // 2 tickets, in stroops
const BIDDER_XLM: i128 = 1_000_000_000; // 100 XLM, in stroops

struct Setup {
    contract: TicketAuctionContractClient<'static>,
    asset: token::Client<'static>,
    native: token::Client<'static>,
    owner: Address,
}

/// Starts an auction for 2 tickets, all the tickets `owner` holds. Another
/// auction's tickets and XLM also sit in the contract, so a wrong payout
/// shows up in the balances.
fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();

    let issuer = Address::generate(&env);
    let owner = Address::generate(&env);
    let asset_address = env.register_stellar_asset_contract(issuer.clone());
    let native_address = env.register_stellar_asset_contract(Address::generate(&env));
    let contract =
        TicketAuctionContractClient::new(&env, &env.register_contract(None, TicketAuctionContract));

    let asset_admin = token::StellarAssetClient::new(&env, &asset_address);
    asset_admin.mint(&owner, &TICKETS);
    asset_admin.mint(&contract.address, &TICKETS);
    token::StellarAssetClient::new(&env, &native_address)
        .mint(&contract.address, &(BIDDER_XLM * 100));

    // Quantities and amounts are passed in hundredths
    contract.start_auction(
        &issuer,
        &owner,
        &AUCTION_ID,
        &asset_address,
        &native_address,
        &200,
        &100,
        &1_000_000,
        &0,
        &0,
    );

    Setup {
        contract,
        asset: token::Client::new(&env, &asset_address),
        native: token::Client::new(&env, &native_address),
        owner,
    }
}

impl Setup {
    fn new_bidder(&self) -> Address {
        let bidder = Address::generate(&self.contract.env);
        token::StellarAssetClient::new(&self.contract.env, &self.native.address)
            .mint(&bidder, &BIDDER_XLM);
        bidder
    }
}

#[test]
fn cancel_without_bids_returns_the_tickets() {
    let s = setup();
    assert_eq!(s.asset.balance(&s.owner), 0);

    s.contract.cancel_auction(&AUCTION_ID, &s.owner);

    assert_eq!(s.asset.balance(&s.owner), TICKETS);
}

#[test]
fn cancel_refunds_exactly_what_each_bidder_paid() {
    let s = setup();
    let (first, second) = (s.new_bidder(), s.new_bidder());
    let contract_xlm = s.native.balance(&s.contract.address);
    s.contract.place_bid(&AUCTION_ID, &first, &500);
    s.contract.place_bid(&AUCTION_ID, &second, &1000);
    assert_eq!(s.native.balance(&second), BIDDER_XLM - 100_000_000);

    s.contract.cancel_auction(&AUCTION_ID, &s.owner);

    assert_eq!(s.native.balance(&first), BIDDER_XLM);
    assert_eq!(s.native.balance(&second), BIDDER_XLM);
    assert_eq!(s.native.balance(&s.contract.address), contract_xlm);
    assert_eq!(s.asset.balance(&s.owner), TICKETS);
}

#[test]
fn cancel_refunds_a_bidder_who_raised_their_own_bid() {
    let s = setup();
    let bidder = s.new_bidder();
    let contract_xlm = s.native.balance(&s.contract.address);
    s.contract.place_bid(&AUCTION_ID, &bidder, &500);
    s.contract.place_bid(&AUCTION_ID, &bidder, &1000);

    s.contract.cancel_auction(&AUCTION_ID, &s.owner);

    assert_eq!(s.native.balance(&bidder), BIDDER_XLM);
    assert_eq!(s.native.balance(&s.contract.address), contract_xlm);
}

#[test]
fn only_the_owner_can_cancel() {
    let s = setup();
    let stranger = s.new_bidder();

    assert!(s
        .contract
        .try_cancel_auction(&AUCTION_ID, &stranger)
        .is_err());

    assert_eq!(s.asset.balance(&s.owner), 0);
}

#[test]
fn cannot_cancel_twice() {
    let s = setup();
    s.contract.cancel_auction(&AUCTION_ID, &s.owner);

    assert!(s
        .contract
        .try_cancel_auction(&AUCTION_ID, &s.owner)
        .is_err());

    assert_eq!(s.asset.balance(&s.owner), TICKETS);
}

#[test]
fn cannot_cancel_a_settled_auction() {
    let s = setup();
    let bidder = s.new_bidder();
    s.contract.place_bid(&AUCTION_ID, &bidder, &1000);
    s.contract.close_auction(&AUCTION_ID, &s.owner);
    assert_eq!(s.asset.balance(&bidder), TICKETS);

    assert!(s
        .contract
        .try_cancel_auction(&AUCTION_ID, &s.owner)
        .is_err());

    assert_eq!(s.native.balance(&bidder), BIDDER_XLM - 100_000_000);
    assert_eq!(s.asset.balance(&s.owner), 0);
}
