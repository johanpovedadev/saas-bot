'use strict';

const path = require('path');
const Database = require('better-sqlite3');
const { logger } = require('../utils/logger');
const financeCrypto = require('./financeCrypto');

const DB_DIR = path.join(__dirname, '..', 'data');
// FINANCE_DB_PATH permite que las pruebas usen una base temporal: antes todas escribian en la
// finance.db real y una prueba con el ID de Johan le dejo el nombre "Test" (oct 2026).
const DB_PATH = process.env.FINANCE_DB_PATH || path.join(DB_DIR, 'finance.db');

let db = null;

function getDb() {
    if (db) return db;
    try {
        const fs = require('fs');
        const dbDir = path.dirname(DB_PATH);
        if (!fs.existsSync(dbDir)) {
            fs.mkdirSync(dbDir, { recursive: true });
        }
        db = new Database(DB_PATH);
        db.pragma('journal_mode = WAL');
        db.exec(`
            CREATE TABLE IF NOT EXISTS finance_users (
                jid TEXT PRIMARY KEY,
                name TEXT NOT NULL DEFAULT '',
                balance INTEGER NOT NULL DEFAULT 0,
                today_spending INTEGER NOT NULL DEFAULT 0,
                last_reset_date TEXT NOT NULL DEFAULT '',
                trial_start INTEGER NOT NULL DEFAULT 0,
                is_premium INTEGER NOT NULL DEFAULT 0,
                transactions TEXT NOT NULL DEFAULT '[]',
                extra TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        // Migrate: add extra column if missing
        try { db.exec('ALTER TABLE finance_users ADD COLUMN extra TEXT NOT NULL DEFAULT \'{}\''); } catch (e) {}
        logger.info(`financeStore: DB opened at ${DB_PATH}`);
        return db;
    } catch (err) {
        logger.error(`financeStore: Failed to open DB: ${err.message}`);
        return null;
    }
}

function rowToFinance(row) {
    if (!row) return null;
    const extra = JSON.parse(row.extra || '{}');

    // Montos cifrados en reposo (AES-256). Soportan migración: si el valor no
    // tiene el prefijo de cifrado, es un dato legacy en claro y se lee tal cual.
    const balance = financeCrypto.isEncrypted(row.balance)
        ? (financeCrypto.decryptAmount(row.balance) ?? 0)
        : (Number(row.balance) || 0);
    const todaySpending = financeCrypto.isEncrypted(row.today_spending)
        ? (financeCrypto.decryptAmount(row.today_spending) ?? 0)
        : (Number(row.today_spending) || 0);
    const transactionsRaw = row.transactions || '[]';
    const transactions = financeCrypto.isEncrypted(transactionsRaw)
        ? JSON.parse(financeCrypto.decrypt(transactionsRaw) || '[]')
        : JSON.parse(transactionsRaw || '[]');
    const goalTarget = financeCrypto.isEncrypted(extra.goalTarget)
        ? (financeCrypto.decryptAmount(extra.goalTarget) ?? 0)
        : (extra.goalTarget || 0);
    const loans = extra.loans
        ? (financeCrypto.isEncrypted(extra.loans)
            ? JSON.parse(financeCrypto.decrypt(extra.loans) || '[]')
            : (Array.isArray(extra.loans) ? extra.loans : []))
        : [];
    // Reglas que Leo aprendió de las respuestas del usuario (números y comercios): cifradas como los movimientos.
    // Modo privado (#139): cifrado como el resto de lo que dice algo de la plata del usuario.
    const privacySettings = extra.privacy && financeCrypto.isEncrypted(extra.privacy)
        ? JSON.parse(financeCrypto.decrypt(extra.privacy) || '{}')
        : {};
    const learnedRules = extra.learnedRules && financeCrypto.isEncrypted(extra.learnedRules)
        ? JSON.parse(financeCrypto.decrypt(extra.learnedRules) || '{}')
        : {};
    // Negocio de la versión paga (28 dic 2026): modo, negocios, facturas e inventario, todo cifrado en un solo campo.
    const business = extra.business && financeCrypto.isEncrypted(extra.business)
        ? (JSON.parse(financeCrypto.decrypt(extra.business) || '{}') || {})
        : {};

    return {
        name: row.name || '',
        balance,
        todaySpending,
        lastResetDate: row.last_reset_date || '',
        trialStart: row.trial_start || 0,
        isPremium: !!row.is_premium || (Date.now() < (extra.premiumUntil || 0)),
        transactions,
        business,
        pendingConfirm: null,
        streak: extra.streak || 0,
        bestStreak: extra.bestStreak || 0,
        streakFreezes: extra.streakFreezes || 0,
        streakLevel: extra.streakLevel || '',
        lastStreakDate: extra.lastStreakDate || '',
        trialLastShown: extra.trialLastShown || 0,
        diagnosticAnswer: extra.diagnosticAnswer || 0,
        firstTransactionDone: extra.firstTransactionDone || false,
        lastCheckinDate: extra.lastCheckinDate || '',
        goalName: extra.goalName || '',
        goalTarget,
        goalStep: extra.goalStep || 0,
        goalTempName: extra.goalTempName || '',
        goalType: extra.goalType || '',
        // Novedades de Leo ya vistas (#129): la versión más nueva que le llegó.
        lastNewsSeen: extra.lastNewsSeen || '',
        // 15 días de IA gratis (#143, parte C).
        aiTrialUntil: extra.aiTrialUntil || 0,
        aiTrialReturnUsed: extra.aiTrialReturnUsed || false,
        aiTrial: extra.aiTrial || null,
        privateMode: Boolean(privacySettings.privateMode),
        privateModeAll: Boolean(privacySettings.privateModeAll),
        lastReportDate: extra.lastReportDate || '',
        milestonesSent: extra.milestonesSent || [],
        medals: extra.medals || [],
        referralCode: extra.referralCode || '',
        invitedBy: extra.invitedBy || '',
        premiumUntil: extra.premiumUntil || 0,
        loans,
        currency: extra.currency || 'COP',
        reviewPromptedAt: extra.reviewPromptedAt || 0,
        lastWeeklyReportDate: extra.lastWeeklyReportDate || '',
        // Informe de la noche según actividad (#123): avisos mandados y desde cuándo Leo sabe el saldo real.
        nightNudge: extra.nightNudge || null,
        balanceSetAt: extra.balanceSetAt || '',
        // Bienvenida exprés (#122, escalón A): "Después" a la oferta de meta y el tip de fijar el chat, una vez.
        expressWelcome: extra.expressWelcome || false,
        goalOfferDeclinedAt: extra.goalOfferDeclinedAt || '',
        pinTipShown: extra.pinTipShown || false,
        // Corregir con botones (#122, escalón B): el último registro y la corrección a medias.
        lastEntryGroup: extra.lastEntryGroup || 0,
        lastEntryAt: extra.lastEntryAt || 0,
        pendingCorrection: extra.pendingCorrection || null,
        // Qué informes quiere (#123, punto 3) y si le sirven (punto 4): 👍/👎 y respuestas tras el informe.
        reportPref: extra.reportPref || 'diario',
        reportFeedback: extra.reportFeedback || { up: 0, down: 0 },
        lastNightReportAt: extra.lastNightReportAt || 0,
        reportReplies: extra.reportReplies || 0,
        reportRepliedAt: extra.reportRepliedAt || 0,
        reportPrefAskedAt: extra.reportPrefAskedAt || 0,
        // Ahorro mensual que el usuario aparta para su meta ("ahorro 2 millones al mes"), cifrado como goalTarget.
        cardStatement: extra.cardStatement && financeCrypto.isEncrypted(extra.cardStatement)
            ? JSON.parse(financeCrypto.decrypt(extra.cardStatement) || 'null')
            : null,
        goalMonthly: financeCrypto.isEncrypted(extra.goalMonthly)
            ? (financeCrypto.decryptAmount(extra.goalMonthly) ?? 0)
            : (extra.goalMonthly || 0),
        // Tiendas (#179, parte B): razón social o NIT → nombre comercial que la persona le enseñó a Leo, cifrado.
        storeAliases: extra.storeAliases && financeCrypto.isEncrypted(extra.storeAliases)
            ? (JSON.parse(financeCrypto.decrypt(extra.storeAliases) || '{}') || {})
            : {},
        pendingStoreQuestion: extra.pendingStoreQuestion || null,
        // Presupuesto por categoría (idea de Kebo, 23 dic 2026): { Comida: 400000 }, cifrado como los montos.
        budgets: extra.budgets && financeCrypto.isEncrypted(extra.budgets)
            ? (JSON.parse(financeCrypto.decrypt(extra.budgets) || '{}') || {})
            : {},
        budgetAlerts: extra.budgetAlerts || {},
        learnedRules
    };
}

function financeToRow(jid, fin) {
    const balanceEnc = financeCrypto.encryptAmount(fin.balance || 0);
    const todayEnc = financeCrypto.encryptAmount(fin.todaySpending || 0);
    const txsEnc = financeCrypto.encrypt(JSON.stringify(fin.transactions || []));
    const businessEnc = financeCrypto.encrypt(JSON.stringify(fin.business || {}));
    if (businessEnc === null) {
        logger.error(`financeStore: cifrado no disponible (Falta FINANCE_ENCRYPTION_KEY), no se persisten datos de ${jid}`);
        return null;
    }
    const goalTargetEnc = financeCrypto.encryptAmount(fin.goalTarget || 0);
    const loansEnc = financeCrypto.encrypt(JSON.stringify(fin.loans || []));
    const rulesEnc = financeCrypto.encrypt(JSON.stringify(fin.learnedRules || {}));
    const goalMonthlyEnc = financeCrypto.encryptAmount(fin.goalMonthly || 0);
    const cardStatementEnc = fin.cardStatement ? financeCrypto.encrypt(JSON.stringify(fin.cardStatement)) : '';
    const storeAliasesEnc = financeCrypto.encrypt(JSON.stringify(fin.storeAliases || {}));
    const budgetsEnc = financeCrypto.encrypt(JSON.stringify(fin.budgets || {}));
    const privacyEnc = financeCrypto.encrypt(JSON.stringify({ privateMode: Boolean(fin.privateMode), privateModeAll: Boolean(fin.privateModeAll) }));
    if (budgetsEnc === null || storeAliasesEnc === null || privacyEnc === null || cardStatementEnc === null || balanceEnc === null || todayEnc === null || txsEnc === null || goalTargetEnc === null || loansEnc === null || rulesEnc === null || goalMonthlyEnc === null) {
        logger.error(`financeStore: cifrado no disponible (Falta FINANCE_ENCRYPTION_KEY), no se persisten datos de ${jid}`);
        return null;
    }
    return {
        jid,
        name: fin.name || '',
        balance: balanceEnc,
        today_spending: todayEnc,
        last_reset_date: fin.lastResetDate || '',
        trial_start: fin.trialStart || 0,
        is_premium: fin.isPremium ? 1 : 0,
        transactions: txsEnc,
        extra: JSON.stringify({
            streak: fin.streak || 0,
            bestStreak: fin.bestStreak || 0,
            streakFreezes: fin.streakFreezes || 0,
            streakLevel: fin.streakLevel || '',
            lastStreakDate: fin.lastStreakDate || '',
            trialLastShown: fin.trialLastShown || 0,
            diagnosticAnswer: fin.diagnosticAnswer || 0,
            firstTransactionDone: fin.firstTransactionDone || false,
            lastCheckinDate: fin.lastCheckinDate || '',
            goalName: fin.goalName || '',
            goalTarget: goalTargetEnc,
            business: businessEnc,
            goalStep: fin.goalStep || 0,
            goalTempName: fin.goalTempName || '',
            goalType: fin.goalType || '',
            lastNewsSeen: fin.lastNewsSeen || '',
            aiTrialUntil: fin.aiTrialUntil || 0,
            aiTrialReturnUsed: fin.aiTrialReturnUsed || false,
            aiTrial: fin.aiTrial || null,
            privacy: privacyEnc,
            lastReportDate: fin.lastReportDate || '',
            milestonesSent: fin.milestonesSent || [],
            medals: fin.medals || [],
            referralCode: fin.referralCode || '',
            invitedBy: fin.invitedBy || '',
            premiumUntil: fin.premiumUntil || 0,
            loans: loansEnc,
            currency: fin.currency || 'COP',
            reviewPromptedAt: fin.reviewPromptedAt || 0,
            lastWeeklyReportDate: fin.lastWeeklyReportDate || '',
            nightNudge: fin.nightNudge || null,
            balanceSetAt: fin.balanceSetAt || '',
            expressWelcome: fin.expressWelcome || false,
            goalOfferDeclinedAt: fin.goalOfferDeclinedAt || '',
            pinTipShown: fin.pinTipShown || false,
            lastEntryGroup: fin.lastEntryGroup || 0,
            lastEntryAt: fin.lastEntryAt || 0,
            pendingCorrection: fin.pendingCorrection || null,
            reportPref: fin.reportPref || 'diario',
            reportFeedback: fin.reportFeedback || { up: 0, down: 0 },
            lastNightReportAt: fin.lastNightReportAt || 0,
            reportReplies: fin.reportReplies || 0,
            reportRepliedAt: fin.reportRepliedAt || 0,
            reportPrefAskedAt: fin.reportPrefAskedAt || 0,
            goalMonthly: goalMonthlyEnc,
            cardStatement: cardStatementEnc,
            storeAliases: storeAliasesEnc,
            pendingStoreQuestion: fin.pendingStoreQuestion || null,
            budgets: budgetsEnc,
            budgetAlerts: fin.budgetAlerts || {},
            learnedRules: rulesEnc
        })
    };
}

function loadFinance(jid) {
    try {
        const d = getDb();
        if (!d || !jid) return null;
        const row = d.prepare('SELECT * FROM finance_users WHERE jid = ?').get(jid);
        return rowToFinance(row);
    } catch (err) {
        logger.error(`financeStore.loadFinance(${jid}): ${err.message}`);
        return null;
    }
}

function saveFinance(jid, fin) {
    try {
        const d = getDb();
        if (!d || !jid || !fin) return false;
        const row = financeToRow(jid, fin);
        if (!row) return false;
        d.prepare(`
            INSERT INTO finance_users (jid, name, balance, today_spending, last_reset_date, trial_start, is_premium, transactions, extra, updated_at)
            VALUES (@jid, @name, @balance, @today_spending, @last_reset_date, @trial_start, @is_premium, @transactions, @extra, datetime('now'))
            ON CONFLICT(jid) DO UPDATE SET
                name = excluded.name,
                balance = excluded.balance,
                today_spending = excluded.today_spending,
                last_reset_date = excluded.last_reset_date,
                trial_start = excluded.trial_start,
                is_premium = excluded.is_premium,
                transactions = excluded.transactions,
                extra = excluded.extra,
                updated_at = excluded.updated_at
        `).run(row);
        return true;
    } catch (err) {
        logger.error(`financeStore.saveFinance(${jid}): ${err.message}`);
        return false;
    }
}

function addTransaction(jid, tx) {
    try {
        const d = getDb();
        if (!d || !jid) return false;
        const row = d.prepare('SELECT transactions FROM finance_users WHERE jid = ?').get(jid);
        const raw = row ? row.transactions : '[]';
        const txs = financeCrypto.isEncrypted(raw)
            ? JSON.parse(financeCrypto.decrypt(raw) || '[]')
            : JSON.parse(raw || '[]');
        txs.push(tx);
        const enc = financeCrypto.encrypt(JSON.stringify(txs));
        if (enc === null) return false;
        d.prepare('UPDATE finance_users SET transactions = ?, updated_at = datetime(\'now\') WHERE jid = ?').run(enc, jid);
        return true;
    } catch (err) {
        logger.error(`financeStore.addTransaction(${jid}): ${err.message}`);
        return false;
    }
}

// Cuentas de prueba/placeholder que NO son usuarios reales (numeros de
// ejemplo de plantillas de config, fixtures de test_finance_*.js, o cuentas
// ya migradas/superadas por otra) - se excluyen de cualquier estadistica
// mostrada a usuarios reales para que la prueba social sea honesta, nunca
// inflada. Ver bot-wasap/COPILOT_RULES.md si esta lista crece.
const NON_REAL_JIDS = new Set([
    '573001234567@c.us',        // numero placeholder de config/businesses/template.config.js
    '212948991647868@lid',      // cuenta vieja de Johan, migrada a 5534032418@telegram
    '573000000302@c.us',        // fixture de tests (rango reservado 573000000XXX)
    '573000000501@c.us',        // fixture de tests (rango reservado 573000000XXX)
    '573000000201@c.us',        // fixture de tests (rango reservado 573000000XXX)
]);

/**
 * Estadisticas agregadas REALES de la comunidad (nunca inventadas) para usar
 * como prueba social en el onboarding/mensajes clave - ej. "ya llevamos X
 * movimientos registrados". Excluye NON_REAL_JIDS. Si la consulta falla,
 * devuelve ceros (el caller debe omitir la linea de prueba social en vez de
 * mostrar un numero roto).
 */
function getCommunityStats() {
    try {
        const d = getDb();
        if (!d) return { totalTransactions: 0, activeUsers: 0 };
        const rows = d.prepare('SELECT jid, transactions FROM finance_users').all();
        let totalTransactions = 0;
        let activeUsers = 0;
        for (const row of rows) {
            if (NON_REAL_JIDS.has(row.jid)) continue;
            let txs = [];
            try {
                const raw = row.transactions;
                txs = financeCrypto.isEncrypted(raw) ? JSON.parse(financeCrypto.decrypt(raw) || '[]') : JSON.parse(raw || '[]');
            } catch (e) { txs = []; }
            if (txs.length > 0) {
                activeUsers++;
                totalTransactions += txs.length;
            }
        }
        return { totalTransactions, activeUsers };
    } catch (err) {
        logger.error(`financeStore.getCommunityStats: ${err.message}`);
        return { totalTransactions: 0, activeUsers: 0 };
    }
}

function closeDb() {
    try {
        if (db) {
            db.close();
            db = null;
            logger.info('financeStore: DB closed');
        }
    } catch (err) {
        logger.error(`financeStore.closeDb: ${err.message}`);
    }
}

process.on('exit', closeDb);
process.on('SIGINT', () => { closeDb(); process.exit(0); });
process.on('SIGTERM', () => { closeDb(); process.exit(0); });

module.exports = {
    loadFinance,
    saveFinance,
    addTransaction,
    getCommunityStats,
    closeDb
};
