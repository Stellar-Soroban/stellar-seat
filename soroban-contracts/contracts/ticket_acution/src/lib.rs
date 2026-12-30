#![no_std]
// The generated contract client has one argument per entry point parameter.
#![allow(clippy::too_many_arguments)]
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, Map, Symbol};

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Auction(Symbol),
}

#[contracttype]
#[derive(Clone)]
pub struct Auction {
    issuer: Address, // Issuer of the ticket Asset
    owner: Address,
    asset_address: Address,
    native_address: Address,
    starting_price: i128,
    highest_bid: i128,
    highest_bidder: Address, // The owner until the first bid arrives
    end_time: u64,
    quantity: i128,
    event_start_time: u64,
    bids: Map<Address, i128>, // Latest bid per bidder. Only `highest_bid` is still in escrow.
}

#[derive(Clone)]
#[contracttype]
pub enum ConstraintDataKey {
    AuctionConstraint(Symbol),
}

#[derive(Clone)]
#[contracttype]
pub struct AuctionConstraint {
    publishing_fee: i128,     // Service fee per purchase
    unitary_commission: i128, // Commission per unit
}

#[contract]
pub struct TicketAuctionContract;

#[contractimpl]
impl TicketAuctionContract {
    /// Starts an auction for tickets held by `owner`.
    pub fn start_auction(
        env: Env,
        issuer: Address,
        owner: Address,
        auction_id: Symbol,      // Unique auction ID
        asset_address: Address,  // Asset's SAC address (hint: starts with "C...")
        native_address: Address, // Asset's SAC address (hint: starts with "C...")
        quantity: i128,
        starting_price: i128,
        event_start_time: u64,    // Event start time in Unix timestamp
        publishing_fee: i128,     // Reseller's publishing fee
        unitary_commission: i128, // Commission per unit
    ) {
        owner.require_auth();

        // The auction ends 24 hours before the event starts.
        let auction_end_time = event_start_time.saturating_sub(86400);

        // Ensure the auction is starting within the allowed time
        let current_time = env.ledger().timestamp();
        if auction_end_time <= current_time {
            panic!("Auction cannot be started. The event is too close.");
        }

        // Transfer the tickets from the owner to the contract address
        let asset = token::Client::new(&env, &asset_address);
        let contract = env.current_contract_address();
        let transfer_quantity = quantity * 100000;
        asset.transfer(&owner, &contract, &transfer_quantity);

        // Initialize the auction
        let auction = Auction {
            issuer,
            owner: owner.clone(),
            asset_address,
            native_address,
            starting_price,
            highest_bid: 0,
            highest_bidder: owner,
            quantity: quantity / 100,
            end_time: auction_end_time,
            event_start_time,
            bids: Map::new(&env),
        };

        let auction_constraint = AuctionConstraint {
            publishing_fee,
            unitary_commission,
        };

        let key = DataKey::Auction(auction_id.clone());
        env.storage().persistent().set(&key, &auction);
        let constraint_key = ConstraintDataKey::AuctionConstraint(auction_id);
        env.storage()
            .persistent()
            .set(&constraint_key, &auction_constraint);
    }

    pub fn view_auction(env: Env, auction_id: Symbol) -> Auction {
        let key = DataKey::Auction(auction_id);
        env.storage().persistent().get(&key).unwrap()
    }

    pub fn place_bid(env: Env, auction_id: Symbol, bidder: Address, bid_amount: i128) {
        bidder.require_auth();
        let key = DataKey::Auction(auction_id);
        let mut auction: Auction = env.storage().persistent().get(&key).unwrap();
        if env.ledger().timestamp() >= auction.end_time {
            panic!("Auction has ended");
        }

        if bid_amount <= auction.highest_bid {
            panic!("Bid is too low");
        }

        // Transfer the bid from the bidder to the contract address
        let native_asset = token::Client::new(&env, &auction.native_address);
        let contract = env.current_contract_address();
        let xlm_amount = bid_amount * 100000;
        native_asset.transfer(&bidder, &contract, &xlm_amount);

        // Refund the previous highest bid, also when the same bidder raises it
        let previous_bid = auction.highest_bid * 100000;
        if previous_bid > 0 {
            native_asset.transfer(&contract, &auction.highest_bidder, &previous_bid);
        }

        auction.highest_bid = bid_amount;
        auction.highest_bidder = bidder.clone();
        auction.bids.set(bidder, bid_amount);

        env.storage().persistent().set(&key, &auction);
    }

    pub fn close_auction(env: Env, auction_id: Symbol, owner: Address) {
        owner.require_auth();
        let key = DataKey::Auction(auction_id.clone());
        let auction: Auction = env.storage().persistent().get(&key).unwrap();
        let constraint_key = ConstraintDataKey::AuctionConstraint(auction_id);
        let auction_constraint: AuctionConstraint =
            env.storage().persistent().get(&constraint_key).unwrap();

        // A settled auction cannot be closed or cancelled again
        env.storage().persistent().remove(&key);
        env.storage().persistent().remove(&constraint_key);

        // Transfer the tickets from the contract address to the highest bidder
        let asset = token::Client::new(&env, &auction.asset_address);
        let contract = env.current_contract_address();
        // Transactions are in stroops, so multiply by 10000000 to get the correct amount
        let asset_quantity = auction.quantity * 10000000;

        if auction.highest_bid == 0 {
            // No bids: return the tickets to the owner
            asset.transfer(&contract, &auction.owner, &asset_quantity);
        } else {
            // Consider reseller's publishing fee and commission
            let issuer_commission =
                (auction_constraint.unitary_commission * auction.highest_bid) / 10000;
            let xlm_to_issuer = (auction_constraint.publishing_fee + issuer_commission) * 100000;
            let xlm_to_owner = (auction.highest_bid * 100000) - xlm_to_issuer;

            let native = token::Client::new(&env, &auction.native_address);
            native.transfer(&contract, &auction.issuer, &xlm_to_issuer);
            native.transfer(&contract, &auction.owner, &xlm_to_owner);
            asset.transfer(&contract, &auction.highest_bidder, &asset_quantity);
        }
    }

    pub fn cancel_auction(env: Env, auction_id: Symbol, owner: Address) {
        owner.require_auth();
        let key = DataKey::Auction(auction_id.clone());
        let auction: Auction = env.storage().persistent().get(&key).unwrap();
        if owner != auction.owner {
            panic!("Only the auction owner can cancel the auction");
        }

        // A cancelled auction cannot be closed or cancelled again
        env.storage().persistent().remove(&key);
        env.storage()
            .persistent()
            .remove(&ConstraintDataKey::AuctionConstraint(auction_id));

        // Transfer the tickets from the contract address back to the owner
        let asset = token::Client::new(&env, &auction.asset_address);
        let contract = env.current_contract_address();
        let asset_quantity = auction.quantity * 10000000;
        asset.transfer(&contract, &auction.owner, &asset_quantity);

        // Refund the highest bid, if there is one, at the scale used in `place_bid`
        let xlm_quantity = auction.highest_bid * 100000;
        if xlm_quantity > 0 {
            let native = token::Client::new(&env, &auction.native_address);
            native.transfer(&contract, &auction.highest_bidder, &xlm_quantity);
        }
    }
}

#[cfg(test)]
mod test;
