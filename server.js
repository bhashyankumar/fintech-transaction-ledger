const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());

// Connection pool targeting the cloud database
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

// ROUTE 1: GET WALLET BALANCES
app.get('/api/wallets', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM user_wallets ORDER BY wallet_id ASC');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ROUTE 2: EXECUTE SECURE ATOMIC MONEY TRANSFER
app.post('/api/transfer', async (req, res) => {
    const { sender_id, receiver_id, amount } = req.body;
    const transferAmount = parseFloat(amount);

    if (transferAmount <= 0) {
        return res.status(400).json({ error: 'Transfer amount must be greater than zero.' });
    }

    const client = await pool.connect();
    try {
        // BEGIN THE TRANSACTION BLOCK
        await client.query('BEGIN');

        // 1. Verify Sender Funds
        const senderCheck = await client.query('SELECT balance FROM user_wallets WHERE wallet_id = $1', [sender_id]);
        if (senderCheck.rows.length === 0) throw new Error('Sender wallet profile missing.');
        
        const senderBalance = parseFloat(senderCheck.rows[0].balance);
        if (senderBalance < transferAmount) {
            throw new Error('Transaction Denied: Insufficient wallet funds.');
        }

        // 2. Debit Sender
        await client.query('UPDATE user_wallets SET balance = balance - $1 WHERE wallet_id = $2', [transferAmount, sender_id]);

        // 3. Credit Receiver
        const receiverCheck = await client.query('SELECT wallet_id FROM user_wallets WHERE wallet_id = $1', [receiver_id]);
        if (receiverCheck.rows.length === 0) throw new Error('Receiver wallet profile missing.');
        
        await client.query('UPDATE user_wallets SET balance = balance + $1 WHERE wallet_id = $2', [transferAmount, receiver_id]);

        // 4. Record Success in Ledger
        await client.query(
            `INSERT INTO wallet_transactions (sender_wallet_id, receiver_wallet_id, amount, status) 
             VALUES ($1, $2, $3, 'SUCCESS')`,
            [sender_id, receiver_id, transferAmount]
        );

        // COMMIT CHANGES PERMANENTLY
        await client.query('COMMIT');
        res.json({ success: true, message: `Transferred ₹${transferAmount} successfully.` });

    } catch (err) {
        // IF FAILURE HAPPENS anywhere, ROLLBACK EVERYTHING TO SAFETY
        await client.query('ROLLBACK');
        
        // Log the failure incident into the ledger database for system compliance auditing
        try {
            await pool.query(
                `INSERT INTO wallet_transactions (sender_wallet_id, receiver_wallet_id, amount, status) 
                 VALUES ($1, $2, $3, 'FAILED')`,
                [sender_id, receiver_id, transferAmount || 0]
            );
        } catch (logErr) { console.error('Ledger logging failed:', logErr.message); }

        res.status(400).json({ error: err.message });
    } finally {
        client.release();
    }
});

// ROUTE 3: VIEW STREAM OF LEDGER HISTORY
app.get('/api/transactions', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM wallet_transactions ORDER BY created_at DESC LIMIT 15');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Fintech Ledger online on port ${PORT}`));