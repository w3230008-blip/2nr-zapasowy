const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DELAY = 1500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CONFIRM_DIALOG_REGEX = /Zamknąć reklamę\?|Stracisz nagrodę|Opuścić reklamę\?|Close ad\?|lose your reward|exit ad\?/i;
const RESUME_BUTTON_REGEX = /^\s*(Wznów|Resume)\s*$/i;
const CLOSE_DIALOG_BUTTON_REGEX = /^\s*(Zamknij|Close)\s*$/i;
const CLOSE_X_REGEX = /^\s*(Zamknij|Close|X|×|✕)\s*$/i;
const SKIP_REWARD_REGEX = /Pomiń nagrodę|Skip reward/i;
const SKIP_REWARD_EXACT_REGEX = /^\s*(Pomiń nagrodę|Skip reward)\s*$/i;
const COUNTDOWN_REGEX = /(nagroda za|pozostało|zostało|koniec za|otrzymasz nagrodę za|reklama zakończy się za|reward in|seconds?\s*remaining|ends in)\s*:?\s*\d+/i;
const REWARD_GRANTED_REGEX = /Nagroda przyznana|Otrzymano nagrodę|Przyznano nagrodę|Zdobyłeś nagrodę|Reward granted|Reward earned|You earned a reward|Możesz zamknąć reklamę/i;
const REWARDED_KEYWORD_REGEX = /Pomiń nagrodę|Skip reward|Stracisz nagrodę|lose your reward|Nagroda za|Otrzymasz nagrodę|Reward in|Nagroda przyznana|Reward granted|Możesz zamknąć reklamę/i;
const OFFERWALL_REGEX = /Obejrzyj reklamę.*odblokować|Obejrzyj krótką reklamę|Dostęp do całej/i;
const OFFERWALL_BTN_SELECTOR = 'button.fc-rewarded-ad-button, button.fc-list-item-button, [role="button"].fc-list-item-button, div.fc-list-item-text-container';
const AD_CLOSE_SELECTOR = '#dismiss-button-element > div, #dismiss-button-element, #dismiss-button, [id^="dismiss-button"], [aria-label*="Zamknij reklam" i], [aria-label*="Close ad" i], [aria-label="Zamknij" i], [aria-label="Close" i], [title*="Zamknij" i], [title*="Close" i]';

function normalizePolishPhone(raw) {
    let phone = (raw || '').trim().replace(/[\s-]+/g, '');
    if (phone.startsWith('+48')) {
        phone = phone.slice(3);
    } else if (phone.startsWith('48') && phone.length === 11) {
        phone = phone.slice(2);
    }
    return phone;
}

async function isInsideAnchorFrame(frame) {
    try {
        const page = frame.page();
        if (!page || frame === page.mainFrame()) return false;
        return await frame.frameElement()
            .then((handle) => handle.evaluate((el) => Boolean(el.closest('ins.adsbygoogle[data-anchor-status], .grippy-host'))))
            .catch(() => false);
    } catch (_) {
        return false;
    }
}

async function getFrameAdText(frame, isMainFrame) {
    return await frame.evaluate((main) => {
        if (!main) return document.body?.innerText || '';
        const parts = [];
        document.querySelectorAll(
            'ins.adsbygoogle, .fc-ab-root, .fc-dialog-container, .fc-dialog-overlay, .fc-monetization-dialog-container, div[id*="vignette"], [role="dialog"]'
        ).forEach((el) => {
            if (el.closest('.okno, .karta, header')) return;
            if (el.innerText) parts.push(el.innerText);
        });
        return parts.join('\n');
    }, isMainFrame).catch(() => '');
}

async function clickFirstVisible(locator, options = {}) {
    const {
        ignoreInsideSiteUI = false,
        timeout = 800,
        ignoreAnchorAds = false,
        excludeTextRegex = null,
        metaOut = null
    } = typeof options === 'boolean' ? { ignoreInsideSiteUI: options } : options;

    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const el = locator.nth(i);
        try {
            if (!(await el.isVisible())) continue;

            const check = await el.evaluate((node, opts) => {
                if (opts.ignoreInsideSiteUI && node.closest('.okno, .karta, header')) return { skip: true };
                if (opts.ignoreAnchorAds && node.closest('ins.adsbygoogle[data-anchor-status], .grippy-host')) return { skip: true };
                const dismissParent = node.closest('#dismiss-button, [id^="dismiss-button"]');
                const combinedText = [
                    node.innerText || '',
                    node.textContent || '',
                    node.getAttribute('aria-label') || '',
                    node.getAttribute('title') || '',
                    dismissParent ? (dismissParent.innerText || '') : '',
                    dismissParent ? (dismissParent.getAttribute('aria-label') || '') : '',
                    dismissParent ? (dismissParent.getAttribute('title') || '') : ''
                ].join(' ');
                if (opts.excludeTextPattern && new RegExp(opts.excludeTextPattern, 'i').test(combinedText)) {
                    return { skip: true };
                }
                return { skip: false, text: combinedText };
            }, {
                ignoreInsideSiteUI,
                ignoreAnchorAds,
                excludeTextPattern: excludeTextRegex ? excludeTextRegex.source : null
            });

            if (check.skip) continue;

            await el.click({ timeout });
            if (metaOut) metaOut.text = check.text;
            return true;
        } catch (_) {
            // Ignoruj elementy odłączone lub chwilowo nieklikalne
        }
    }
    return false;
}

async function dismissConsentIfVisible(page) {
    if (!page || page.isClosed()) return false;
    const consentBtn = page.locator('button.fc-cta-consent, button[aria-label="Zgadzam się"], button:has-text("Zgadzam się")');
    if (await clickFirstVisible(consentBtn, { ignoreInsideSiteUI: false })) {
        console.log('[Runner] Kliknięto przycisk "Zgadzam się"');
        await sleep(500);
        return true;
    }
    return false;
}

async function getAdConfirmDialogFrame(page) {
    if (!page || page.isClosed()) return null;

    for (const frame of page.frames()) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;

            const isMainFrame = frame === page.mainFrame();
            const text = await getFrameAdText(frame, isMainFrame);
            if (!CONFIRM_DIALOG_REGEX.test(text)) continue;

            const matches = frame.getByText(CONFIRM_DIALOG_REGEX);
            const count = await matches.count().catch(() => 0);
            for (let i = 0; i < count; i++) {
                const el = matches.nth(i);
                if (!(await el.isVisible().catch(() => false))) continue;
                if (isMainFrame) {
                    const insideSite = await el.evaluate((n) => Boolean(n.closest('.okno, .karta, header'))).catch(() => false);
                    if (insideSite) continue;
                }
                return frame;
            }
        } catch (_) {
            // Ignoruj niedostępne ramki
        }
    }

    return null;
}

async function clickDialogButton(frames, labelRegex) {
    for (const frame of frames) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;

            const isMainFrame = frame.page() && frame === frame.page().mainFrame();
            const opts = {
                ignoreInsideSiteUI: Boolean(isMainFrame),
                timeout: 1200,
                ignoreAnchorAds: true
            };

            const btnLoc = frame.locator('button, [role="button"], a').filter({ hasText: labelRegex });
            if (await clickFirstVisible(btnLoc, opts)) {
                return true;
            }

            const textLoc = frame.getByText(labelRegex);
            if (await clickFirstVisible(textLoc, opts)) {
                return true;
            }
        } catch (_) {
            // Ignoruj niedostępne ramki
        }
    }

    return false;
}

async function isRewardedCountdownRunning(page) {
    if (!page || page.isClosed()) return false;
    for (const frame of page.frames()) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;
            const isMainFrame = frame === page.mainFrame();
            const text = await getFrameAdText(frame, isMainFrame);
            if (COUNTDOWN_REGEX.test(text)) {
                return true;
            }
        } catch (_) {
            // Ignoruj niedostępne ramki
        }
    }
    return false;
}

async function inspectRewardedAdState(page) {
    const state = {
        hasConfirmDialog: false,
        hasCountdown: false,
        hasSkipRewardButton: false,
        hasRewardGranted: false,
        hasRewardedKeywords: false,
        hasNormalCloseButton: false
    };
    if (!page || page.isClosed()) return state;

    for (const frame of page.frames()) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;

            const isMainFrame = frame === page.mainFrame();
            const text = await getFrameAdText(frame, isMainFrame);

            if (COUNTDOWN_REGEX.test(text)) state.hasCountdown = true;
            if (REWARD_GRANTED_REGEX.test(text)) state.hasRewardGranted = true;
            if (REWARDED_KEYWORD_REGEX.test(text)) state.hasRewardedKeywords = true;

            if (CONFIRM_DIALOG_REGEX.test(text)) {
                const confirmLoc = frame.getByText(CONFIRM_DIALOG_REGEX);
                const cCount = await confirmLoc.count().catch(() => 0);
                for (let i = 0; i < cCount; i++) {
                    const el = confirmLoc.nth(i);
                    if (!(await el.isVisible().catch(() => false))) continue;
                    if (isMainFrame) {
                        const insideSite = await el.evaluate((n) => Boolean(n.closest('.okno, .karta, header'))).catch(() => false);
                        if (insideSite) continue;
                    }
                    state.hasConfirmDialog = true;
                    break;
                }
            }

            if (!isMainFrame && SKIP_REWARD_REGEX.test(text)) {
                const skipLoc = frame.getByText(SKIP_REWARD_REGEX);
                const sCount = await skipLoc.count().catch(() => 0);
                for (let i = 0; i < sCount; i++) {
                    if (await skipLoc.nth(i).isVisible().catch(() => false)) {
                        state.hasSkipRewardButton = true;
                        break;
                    }
                }
            }

            if (!state.hasNormalCloseButton) {
                const closeCandidates = frame.locator(AD_CLOSE_SELECTOR);
                const count = await closeCandidates.count().catch(() => 0);
                for (let i = 0; i < count; i++) {
                    const el = closeCandidates.nth(i);
                    if (!(await el.isVisible().catch(() => false))) continue;
                    const meta = await el.evaluate((node, skipMainUI) => {
                        if (skipMainUI && node.closest('.okno, .karta, header')) return null;
                        if (node.closest('ins.adsbygoogle[data-anchor-status], .grippy-host')) return null;
                        const parent = node.closest('#dismiss-button, [id^="dismiss-button"]');
                        return [
                            node.innerText || '',
                            node.textContent || '',
                            node.getAttribute('aria-label') || '',
                            node.getAttribute('title') || '',
                            parent ? (parent.innerText || '') : '',
                            parent ? (parent.getAttribute('aria-label') || '') : '',
                            parent ? (parent.getAttribute('title') || '') : ''
                        ].join(' ');
                    }, isMainFrame).catch(() => null);

                    if (meta !== null && !SKIP_REWARD_REGEX.test(meta)) {
                        state.hasNormalCloseButton = true;
                        break;
                    }
                }
            }
        } catch (_) {
            // Ignoruj ramki, które zniknęły w trakcie sprawdzania
        }
    }

    return state;
}

async function hideBlockingAdOverlays(page) {
    if (!page || page.isClosed()) return 0;

    return await page.evaluate(() => {
        let count = 0;

        const directSelectors = [
            'ins.adsbygoogle[data-anchor-status]',
            'ins.adsbygoogle[data-vignette-loaded]',
            '.fc-ab-root',
            '.fc-dialog-container',
            '.fc-dialog-overlay',
            '.fc-monetization-dialog-container',
            '.google-auto-placed',
            'div[id*="vignette"]'
        ];
        for (const sel of directSelectors) {
            document.querySelectorAll(sel).forEach((el) => {
                if (el.closest('.okno, .karta, header, form')) return;
                const style = window.getComputedStyle(el);
                if (
                    style.position === 'fixed' ||
                    el.hasAttribute('data-anchor-status') ||
                    el.hasAttribute('data-vignette-loaded') ||
                    el.classList.contains('fc-dialog-container') ||
                    el.classList.contains('fc-dialog-overlay') ||
                    el.classList.contains('fc-monetization-dialog-container') ||
                    el.classList.contains('fc-ab-root')
                ) {
                    if (el.style.display !== 'none') {
                        el.style.setProperty('display', 'none', 'important');
                        count++;
                    }
                }
            });
        }

        document.querySelectorAll('div, ins, iframe, aside').forEach((el) => {
            if (el.closest('.okno, .karta, header, form')) return;
            const style = window.getComputedStyle(el);
            if (style.position !== 'fixed') return;

            const id = (el.id || '').toLowerCase();
            const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
            const src = (el.getAttribute('src') || '').toLowerCase();
            const hasAdChild = Boolean(
                el.querySelector(
                    'ins.adsbygoogle, iframe[id^="aswift"], iframe[id^="google_ads"], iframe[src*="doubleclick"], iframe[src*="googlesyndication"]'
                )
            );

            if (
                id.includes('google') ||
                id.includes('aswift') ||
                cls.includes('adsbygoogle') ||
                cls.includes('fc-') ||
                src.includes('doubleclick') ||
                src.includes('googlesyndication') ||
                hasAdChild
            ) {
                if (el.style.display !== 'none') {
                    el.style.setProperty('display', 'none', 'important');
                    count++;
                }
            }
        });

        if (count > 0) {
            if (document.documentElement) {
                document.documentElement.style.setProperty('overflow', 'auto', 'important');
            }
            if (document.body) {
                document.body.style.setProperty('overflow', 'auto', 'important');
                document.body.style.setProperty('pointer-events', 'auto', 'important');
            }
        }

        return count;
    }).catch(() => 0);
}

async function dismissAdsAndConsent(page, hideFloatingAdsOnMain = false, options = {}) {
    if (!page || page.isClosed()) return false;
    const {
        allowSkipRewarded = false,
        onAction = null
    } = options;

    let closedAny = false;
    const emit = (action) => {
        if (typeof onAction === 'function') onAction(action);
    };

    // 1. Okienko zgody ("Zgadzam się")
    if (await dismissConsentIfVisible(page)) {
        emit('consent');
        closedAny = true;
    }

    // 2. Okno potwierdzenia ("Zamknąć reklamę? / Stracisz nagrodę") sprawdzane PRZED #dismiss-button we wszystkich ramkach
    const confirmFrame = await getAdConfirmDialogFrame(page);
    if (confirmFrame) {
        const candidateFrames = [confirmFrame, ...page.frames().filter((f) => f !== confirmFrame)];
        if (!allowSkipRewarded) {
            emit('dialog_seen_while_watching');
            if (await clickDialogButton(candidateFrames, RESUME_BUTTON_REGEX)) {
                console.log('[Runner] Wykryto okno "Zamknąć reklamę?" podczas oglądania — kliknięto "WZNÓW"');
                emit('dialog_resume');
                closedAny = true;
                await sleep(500);
            }
        } else {
            if (await clickDialogButton(candidateFrames, CLOSE_DIALOG_BUTTON_REGEX)) {
                console.log('[Runner] Wykryto okno "Zamknąć reklamę?" — kliknięto "ZAMKNIJ"');
                emit('dialog_close');
                closedAny = true;
                await sleep(600);
            }
        }

        if (hideFloatingAdsOnMain) {
            const hiddenCount = await hideBlockingAdOverlays(page);
            if (hiddenCount > 0) {
                console.log(`[Runner] Ukryto zasłaniające nakładki reklamowe na bramce (${hiddenCount})`);
                closedAny = true;
            }
        }
        return closedAny;
    }

    // 3. Jeśli trwa odliczanie do nagrody i nie wolno jeszcze pomijać, nie klikaj przycisków zamknięcia
    if (!hideFloatingAdsOnMain && !allowSkipRewarded && await isRewardedCountdownRunning(page)) {
        return closedAny;
    }

    // 4. Zamykanie nakładek reklamowych na stronie i w ramkach iframe
    // Bez .grippy-host / "Collapse" / "Zwiń", bo one tylko zwijają i rozwijają dolny pasek Anchor Ad w pętli
    for (const frame of page.frames()) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;

            const isMainFrame = frame === page.mainFrame();

            // Jeśli wolno pominąć reklamę z nagrodą, najpierw obsłuż tekst "Pomiń nagrodę" / "Skip reward"
            if (allowSkipRewarded) {
                const skipTextLoc = frame.getByText(SKIP_REWARD_EXACT_REGEX);
                if (await clickFirstVisible(skipTextLoc, { ignoreInsideSiteUI: isMainFrame, timeout: 800, ignoreAnchorAds: true })) {
                    console.log('[Runner] Kliknięto "Pomiń nagrodę" — oczekuję na okno potwierdzenia lub zamknięcie...');
                    emit('skip_reward');
                    closedAny = true;
                    await sleep(500);
                    break;
                }
            }

            const adSpecificClose = frame.locator(AD_CLOSE_SELECTOR);
            const clickedMeta = {};
            if (await clickFirstVisible(adSpecificClose, {
                ignoreInsideSiteUI: isMainFrame,
                timeout: 800,
                ignoreAnchorAds: true,
                excludeTextRegex: allowSkipRewarded ? null : SKIP_REWARD_REGEX,
                metaOut: clickedMeta
            })) {
                if (SKIP_REWARD_REGEX.test(clickedMeta.text || '')) {
                    console.log('[Runner] Kliknięto "Pomiń nagrodę" (przycisk #dismiss-button)...');
                    emit('skip_reward');
                } else {
                    console.log('[Runner] Zamknięto reklamę (przycisk zamknięcia)');
                    emit('close_ad');
                }
                closedAny = true;
                await sleep(400);
                break;
            }

            const textCloseBtn = frame.locator('button, [role="button"], a').filter({ hasText: CLOSE_X_REGEX });
            if (await clickFirstVisible(textCloseBtn, {
                ignoreInsideSiteUI: isMainFrame,
                timeout: 800,
                ignoreAnchorAds: true,
                excludeTextRegex: allowSkipRewarded ? null : SKIP_REWARD_REGEX
            })) {
                console.log('[Runner] Zamknięto reklamę ("Zamknij" / "X")');
                emit('close_ad');
                closedAny = true;
                await sleep(400);
                break;
            }

            const textClose = frame.getByText(CLOSE_X_REGEX);
            if (await clickFirstVisible(textClose, {
                ignoreInsideSiteUI: isMainFrame,
                timeout: 800,
                ignoreAnchorAds: true,
                excludeTextRegex: allowSkipRewarded ? null : SKIP_REWARD_REGEX
            })) {
                console.log('[Runner] Zamknięto reklamę ("Zamknij" / "X")');
                emit('close_ad');
                closedAny = true;
                await sleep(400);
                break;
            }
        } catch (_) {
            // Ignoruj ramki, które zniknęły w trakcie sprawdzania
        }
    }

    // 5. Na głównej stronie bramki ukryj wszystkie pływające nakładki reklamowe (fixed / vignette / anchor)
    if (hideFloatingAdsOnMain) {
        const hiddenCount = await hideBlockingAdOverlays(page);
        if (hiddenCount > 0) {
            console.log(`[Runner] Ukryto zasłaniające nakładki reklamowe na bramce (${hiddenCount})`);
            closedAny = true;
        }
    }

    return closedAny;
}

async function hasBlockingAdOverlay(page) {
    if (!page || page.isClosed()) return false;

    return await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const candidates = document.querySelectorAll(
            'ins.adsbygoogle:not([data-anchor-status]), iframe[id^="google_ads"], iframe[id^="aswift"], div[id*="vignette"], .fc-ab-root, .fc-dialog-container, .fc-dialog-overlay, .fc-monetization-dialog-container'
        );
        for (const el of candidates) {
            if (el.closest('ins.adsbygoogle[data-anchor-status], .grippy-host')) continue;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width >= vw * 0.5 && rect.height >= vh * 0.4) {
                return true;
            }
        }
        return false;
    }).catch(() => false);
}

async function waitForReady(page, selector, timeout = 15000, hideAds = false) {
    const deadline = Date.now() + timeout;
    const locator = page.locator(selector);

    while (Date.now() < deadline) {
        await dismissAdsAndConsent(page, hideAds);

        const count = await locator.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
            const el = locator.nth(i);
            if (await el.isVisible().catch(() => false)) {
                return el;
            }
        }

        await sleep(300);
    }

    throw new Error(`Przekroczono czas oczekiwania (${timeout} ms) na element: ${selector}`);
}

async function isTaskModalUnlocked(mainPage) {
    if (!mainPage || mainPage.isClosed()) return false;
    const modal = mainPage.locator('div.okno.okno--zadania');
    const isModalVisible = await modal.isVisible().catch(() => false);
    if (!isModalVisible) return true;

    return await mainPage.locator('#ocena-forma').isVisible().catch(() => false);
}

async function logPageTaskScripts(page, label) {
    if (!page || page.isClosed()) return;
    const scripts = await page.evaluate(async () => {
        const results = [];
        const origin = window.location.origin;
        const extScripts = Array.from(document.querySelectorAll('script[src]'))
            .map((s) => s.src)
            .filter((src) => src.startsWith(origin));

        for (const src of extScripts) {
            try {
                const txt = await fetch(src).then((r) => r.text());
                const idx = txt.search(/visibilitychange|addEventListener\(['"]focus['"]|akcja=sprawdz/);
                if (idx !== -1) {
                    const start = Math.max(0, idx - 400);
                    results.push(`[EXT ${src}] ` + txt.slice(start, start + 2400).replace(/\s+/g, ' '));
                }
            } catch (_) {
                // Ignoruj błędy pobrania
            }
        }

        return results;
    }).catch(() => []);

    if (scripts.length > 0) {
        console.log(`[DEBUG-JS ${label}] Znaleziono ${scripts.length} skrypt(y):`);
        scripts.forEach((s, idx) => console.log(`[DEBUG-JS ${label} #${idx + 1}] ${s}`));
    }
}

async function forceFocusOnMainPage(page) {
    if (!page || page.isClosed()) return;

    await page.bringToFront().catch(() => {});
    await page.mouse.click(8, 8).catch(() => {});

    const focusInfo = await page.evaluate(() => {
        try {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        } catch (_) {
            // Ignoruj jeśli przeglądarka blokuje
        }

        window.focus();
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pageshow'));

        return {
            hasFocus: document.hasFocus(),
            hidden: document.hidden,
            visibilityState: document.visibilityState
        };
    }).catch(() => null);

    console.log('[Runner] Wymuszono powrót fokusu na głównej karcie:', JSON.stringify(focusInfo));
}

async function isOfferwallVisible(page) {
    if (!page || page.isClosed()) return false;

    for (const frame of page.frames()) {
        try {
            if (frame.url().includes('recaptcha')) continue;
            if (await isInsideAnchorFrame(frame)) continue;

            const btnLoc = frame.locator(OFFERWALL_BTN_SELECTOR);
            const btnCount = await btnLoc.count().catch(() => 0);
            for (let i = 0; i < btnCount; i++) {
                if (await btnLoc.nth(i).isVisible().catch(() => false)) return true;
            }

            const textLoc = frame.getByText(OFFERWALL_REGEX);
            const textCount = await textLoc.count().catch(() => 0);
            for (let i = 0; i < textCount; i++) {
                if (await textLoc.nth(i).isVisible().catch(() => false)) return true;
            }
        } catch (_) {
            // Ignoruj ramki w trakcie przeładowania
        }
    }

    return false;
}

async function tryClickOfferwall(adPage) {
    for (const frame of adPage.frames()) {
        if (frame.url().includes('recaptcha')) continue;
        if (await isInsideAnchorFrame(frame)) continue;

        const candidates = [
            frame.locator(OFFERWALL_BTN_SELECTOR),
            frame.locator('button, [role="button"], a').filter({ hasText: OFFERWALL_REGEX }),
            frame.getByText(OFFERWALL_REGEX)
        ];

        for (const locator of candidates) {
            try {
                if (await clickFirstVisible(locator, { ignoreInsideSiteUI: false, timeout: 1500 })) {
                    console.log('[Runner] Kliknięto opcję Offerwall (uruchomienie reklamy)');
                    return true;
                }
            } catch (_) {
                // Ignoruj ramki w trakcie przeładowania
            }
        }
    }

    return false;
}

async function handleAdVerificationPage(adPage, mainPage, timeout = 120000, isServerTaskDone = () => false) {
    const startedAt = Date.now();
    const deadline = startedAt + timeout;

    const MAX_OFFERWALL_CLICKS = 2;
    const REWARDED_WAIT_MS = 35000;
    const MAX_STUCK_CLOSE_ATTEMPTS = 6;
    const POST_CLOSE_WAIT_MS = 5000;

    let offerwallClicks = 0;
    let lastOfferwallClick = 0;
    let offerwallStuckCount = 0;
    let rewardedAdStartedAt = 0;
    let sawSkipRewardButton = false;
    let sawEarlyCloseWarning = false;
    let skippedAfterMaxWait = false;
    let lastWatchLogAt = 0;
    let loggedWatchDone = false;
    let loggedSkipFallback = false;
    let loggedCountdownDone = false;
    let closedAdAt = 0;
    let stuckCloseAttempts = 0;

    const resetAdWatchState = () => {
        rewardedAdStartedAt = 0;
        sawSkipRewardButton = false;
        sawEarlyCloseWarning = false;
        lastWatchLogAt = 0;
        loggedWatchDone = false;
        loggedSkipFallback = false;
    };

    const handleCloseResult = async (lastAction, isVerified) => {
        if (lastAction === 'skip_reward' || lastAction === 'dialog_resume' || lastAction === 'consent') {
            return;
        }

        await sleep(300);
        const stillBlocking = await hasBlockingAdOverlay(adPage);
        if (!stillBlocking) {
            stuckCloseAttempts = 0;
            closedAdAt = Date.now();
            resetAdWatchState();
            console.log('[Runner] Zamknięto blokującą reklamę — odczekuję przed powrotem...');
        } else {
            stuckCloseAttempts++;
            console.log(`[Runner] Nakładka reklamowa nadal widoczna po próbie zamknięcia (${stuckCloseAttempts}/${MAX_STUCK_CLOSE_ATTEMPTS}).`);
            if (stuckCloseAttempts >= MAX_STUCK_CLOSE_ATTEMPTS && isVerified) {
                console.log('[Runner] Reklama nie zamknęła się przyciskami mimo zaliczonego zadania — ukrywam nakładki na reklama.php.');
                await hideBlockingAdOverlays(adPage);
                stuckCloseAttempts = 0;
                closedAdAt = Date.now();
                resetAdWatchState();
            }
        }
    };

    console.log('[Runner] Oczekiwanie na przejście weryfikacji reklamowej...');
    await adPage.waitForLoadState('load', { timeout: 5000 }).catch(() => {});

    while (Date.now() < deadline) {
        if (adPage.isClosed()) {
            console.log('[Runner] Karta z reklamą została zamknięta');
            return;
        }

        if (adPage !== mainPage && Date.now() - startedAt > 5000 && await isTaskModalUnlocked(mainPage)) {
            console.log('[Runner] Okno zadań na głównej karcie odblokowało się automatycznie.');
            return;
        }

        const adText = await adPage.evaluate(() => document.body?.innerText || '').catch(() => '');
        const isReadyText = /Gotowe\.\s*Wr[óo][ćc] do bramki/i.test(adText);
        const isVerified = isServerTaskDone() || isReadyText;
        const hasBlockingAd = await hasBlockingAdOverlay(adPage);
        const offerwallVisible = await isOfferwallVisible(adPage);
        const adState = await inspectRewardedAdState(adPage);

        const isVignette = adPage.url().includes('#google_vignette') && !adState.hasRewardedKeywords;
        const isRewardedContext = !isVignette && (
            adState.hasRewardedKeywords ||
            adState.hasCountdown ||
            adState.hasSkipRewardButton ||
            adState.hasConfirmDialog ||
            adPage.url().includes('#goog_fullscreen_ad') ||
            (offerwallClicks > 0 && hasBlockingAd && !offerwallVisible)
        );

        // 1. Zawsze jako PIERWSZE obsłuż okno potwierdzenia ("Zamknąć reklamę? / Stracisz nagrodę")
        if (adState.hasConfirmDialog) {
            const elapsedWatching = rewardedAdStartedAt > 0 ? Date.now() - rewardedAdStartedAt : 0;
            const allowCloseDialog = isVignette || !isRewardedContext || (rewardedAdStartedAt > 0 && elapsedWatching >= REWARDED_WAIT_MS);
            if (!allowCloseDialog) {
                sawEarlyCloseWarning = true;
            }
            let lastAction = null;
            await dismissAdsAndConsent(adPage, false, {
                allowSkipRewarded: allowCloseDialog,
                onAction: (action) => { lastAction = action; }
            });
            if (allowCloseDialog) {
                await handleCloseResult(lastAction, isVerified);
            }
            await sleep(500);
            continue;
        }

        // 2. Zgody cookies mogą pojawić się w dowolnym momencie
        if (await dismissConsentIfVisible(adPage)) {
            continue;
        }

        // 3. Okno wyboru Google Offerwall ("Obejrzyj reklamę, aby odblokować!")
        if (offerwallVisible) {
            if (offerwallClicks >= 1 && skippedAfterMaxWait && isVerified) {
                offerwallStuckCount++;
                await dismissAdsAndConsent(adPage, false, { allowSkipRewarded: true });
                if (offerwallStuckCount >= 2) {
                    console.log('[Runner] Offerwall pojawił się ponownie mimo zaliczonego zadania — ukrywam nakładki na reklama.php.');
                    await hideBlockingAdOverlays(adPage);
                    closedAdAt = Date.now();
                    resetAdWatchState();
                }
                await sleep(500);
                continue;
            }

            if (offerwallClicks < MAX_OFFERWALL_CLICKS && Date.now() - lastOfferwallClick > 3000) {
                if (await tryClickOfferwall(adPage)) {
                    offerwallClicks++;
                    lastOfferwallClick = Date.now();
                    resetAdWatchState();
                    rewardedAdStartedAt = Date.now();
                    offerwallStuckCount = 0;
                    await sleep(1500);
                    continue;
                }
            }

            if (Date.now() - lastOfferwallClick <= 3000) {
                await sleep(500);
                continue;
            }
        }

        // 4. Oglądanie reklamy z nagrodą (czekamy na naturalne zakończenie lub maks. 35 s)
        if (hasBlockingAd && isRewardedContext) {
            if (rewardedAdStartedAt === 0) {
                rewardedAdStartedAt = Date.now();
            }
            if (adState.hasSkipRewardButton) {
                sawSkipRewardButton = true;
            }

            const elapsedWatching = Date.now() - rewardedAdStartedAt;
            const rewardComplete =
                adState.hasRewardGranted ||
                (!sawEarlyCloseWarning && sawSkipRewardButton && !adState.hasSkipRewardButton && !adState.hasCountdown && adState.hasNormalCloseButton) ||
                (!sawEarlyCloseWarning && !adState.hasSkipRewardButton && !adState.hasCountdown && adState.hasNormalCloseButton && elapsedWatching >= 6000);
            const timedOutWatching = elapsedWatching >= REWARDED_WAIT_MS;

            if (!rewardComplete && !timedOutWatching) {
                if (lastWatchLogAt === 0 || Date.now() - lastWatchLogAt >= 5000) {
                    console.log(`[Runner] Oglądam reklamę z nagrodą (${Math.floor(elapsedWatching / 1000)}/${Math.round(REWARDED_WAIT_MS / 1000)} s)...`);
                    lastWatchLogAt = Date.now();
                }
                await sleep(500);
                continue;
            }

            if (rewardComplete && !loggedWatchDone) {
                loggedWatchDone = true;
                console.log('[Runner] Reklama z nagrodą zakończona — zamykam reklamę.');
            } else if (timedOutWatching && !loggedSkipFallback) {
                loggedSkipFallback = true;
                skippedAfterMaxWait = true;
                console.log(`[Runner] Reklama z nagrodą nadal aktywna po ${Math.round(REWARDED_WAIT_MS / 1000)} s — próbuję ją pominąć/zamknąć.`);
            }

            let lastAction = null;
            await dismissAdsAndConsent(adPage, false, {
                allowSkipRewarded: timedOutWatching,
                onAction: (action) => { lastAction = action; }
            });
            await handleCloseResult(lastAction, isVerified);
            await sleep(500);
            continue;
        }

        // 5. Zwykła blokująca reklama (np. winieta #google_vignette / pełnoekranowa bez nagrody)
        if (hasBlockingAd && !isRewardedContext) {
            let lastAction = null;
            await dismissAdsAndConsent(adPage, false, {
                allowSkipRewarded: true,
                onAction: (action) => { lastAction = action; }
            });
            await handleCloseResult(lastAction, isVerified);
            await sleep(500);
            continue;
        }

        // Brak blokującej reklamy — poczekaj chwilę jeśli reklama z Offerwall właśnie się ładuje
        stuckCloseAttempts = 0;
        if (offerwallClicks > 0 && Date.now() - lastOfferwallClick <= 4000 && closedAdAt === 0) {
            await sleep(500);
            continue;
        }
        if (Date.now() - lastOfferwallClick > 4000) {
            resetAdWatchState();
        }

        // 6. Sprawdź czy trwa jeszcze odliczanie "Poczekaj X s" na reklama.php
        const countdownMatch = adText.match(/Poczekaj\s+(\d+)\s*s/i);
        const elapsed = Date.now() - startedAt;

        if (countdownMatch && !isVerified && elapsed < 12000) {
            await sleep(500);
            continue;
        }

        if (!loggedCountdownDone) {
            loggedCountdownDone = true;
            console.log('[Runner] Odliczanie na karcie reklamy zakończone. Tekst:', adText.replace(/\s+/g, ' ').trim().slice(0, 220));
        }

        // 7. Po zamknięciu blokującej reklamy odczekaj min. 5 s przed kliknięciem #powrot
        if (closedAdAt > 0 && Date.now() - closedAdAt < POST_CLOSE_WAIT_MS) {
            await sleep(500);
            continue;
        }

        // 8. Kliknięcie przycisku powrotu ("Wróć do bramki SMS" / #powrot)
        const returnBtn = adPage.locator('#powrot, button:has-text("Wróć do bramki SMS"), a:has-text("Wróć do bramki SMS")');
        if (await clickFirstVisible(returnBtn, { ignoreInsideSiteUI: false })) {
            console.log('[Runner] Kliknięto przycisk "Wróć do bramki SMS" (#powrot)');

            const navDeadline = Date.now() + 8000;
            let adAppearedAfterPowrot = false;

            while (Date.now() < navDeadline) {
                if (adPage.isClosed()) {
                    console.log('[Runner] Karta z reklamą zamknęła się po kliknięciu #powrot');
                    return;
                }
                if (!adPage.url().includes('reklama.php') && !adPage.url().includes('#google_vignette')) {
                    console.log('[Runner] Przekierowano z reklama.php na:', adPage.url());
                    await adPage.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
                    await sleep(DELAY);
                    return;
                }
                if (await hasBlockingAdOverlay(adPage)) {
                    console.log('[Runner] Pojawiła się reklama po kliknięciu #powrot — wracam do pętli obsługi reklam.');
                    adAppearedAfterPowrot = true;
                    break;
                }
                await sleep(400);
            }

            if (!adAppearedAfterPowrot) {
                return;
            }
        }

        await sleep(500);
    }

    throw new Error(`Przekroczono czas oczekiwania (${timeout} ms) na zakończenie weryfikacji reklamy.`);
}

async function submitOptionalRating(page) {
    if (!page || page.isClosed()) return false;

    const ratingForm = page.locator('#ocena-forma');
    try {
        await ratingForm.waitFor({ state: 'visible', timeout: 2500 });
    } catch (_) {
        return false;
    }

    const star5 = page.locator('#ocena-5, label[for="ocena-5"], #ocena-forma fieldset label:first-of-type');
    if (await clickFirstVisible(star5, { ignoreInsideSiteUI: false })) {
        console.log('[Runner] Wybrano ocenę 5/5');
        await sleep(300);
    }

    const submitRating = page.locator('#ocena-wyslij, button:has-text("Wyślij ocenę")');
    if (await clickFirstVisible(submitRating, { ignoreInsideSiteUI: false })) {
        console.log('[Runner] Kliknięto "Wyślij ocenę" (#ocena-wyslij)');
        await sleep(DELAY);
    }

    return true;
}

async function saveDiagnostics(diagPage, screenshotPath) {
    if (!diagPage || diagPage.isClosed()) return;

    await diagPage.waitForLoadState('domcontentloaded').catch(() => {});
    await dismissAdsAndConsent(diagPage, true, { allowSkipRewarded: true });

    const url = diagPage.url();
    const bodyText = await diagPage.evaluate(() => document.body?.innerText?.slice(0, 1500) || '').catch(() => '');

    console.error('--- DIAGNOSTYKA ---');
    console.error('URL:', url);
    console.error('Fragment treści strony:\n', bodyText);
    console.error('-------------------');

    try {
        await diagPage.screenshot({
            path: screenshotPath,
            fullPage: true,
            animations: 'disabled',
            timeout: 10000
        });
        console.log(`Zapisano zrzut ekranu: ${screenshotPath}`);
    } catch (shotErr) {
        console.error('Nie udało się zrobić fullPage screenshota:', shotErr.message);
        await diagPage.screenshot({ path: screenshotPath, timeout: 5000 })
            .then(() => console.log(`Zapisano zwykły zrzut ekranu: ${screenshotPath}`))
            .catch((e) => console.error('Całkowity błąd screenshota:', e.message));
    }
}

(async () => {
    console.log('[Runner] Uruchamianie skryptu mojabramka.pl...');

    const phone = normalizePolishPhone(process.env.TIKTOK_PHONE);
    if (!phone) {
        console.error('BŁĄD: BRAK NUMERU TELEFONU W SEKRETACH (TIKTOK_PHONE)!');
        process.exit(1);
    }

    const senderPhone = normalizePolishPhone(process.env.SENDER_PHONE || '600100200');
    const messageText = process.env.SMS_MESSAGE || 'mojabramka.pl';
    const headless = process.env.HEADLESS !== 'false';

    const videosDir = path.resolve(__dirname, 'videos');
    const rawVideosDir = path.join(videosDir, '.raw');
    fs.mkdirSync(rawVideosDir, { recursive: true });

    const launchOptions = {
        headless,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    };

    if (process.env.PROXY_SERVER) {
        launchOptions.proxy = { server: process.env.PROXY_SERVER };
        console.log('[Runner] Używam proxy:', process.env.PROXY_SERVER);
    }

    const browser = await chromium.launch(launchOptions);

    const context = await browser.newContext({
        locale: 'pl-PL',
        timezoneId: 'Europe/Warsaw',
        viewport: { width: 1366, height: 768 },
        recordVideo: {
            dir: rawVideosDir,
            size: { width: 1366, height: 768 }
        }
    });

    let initialPageLoaded = false;
    let serverTaskDone = false;

    context.on('response', async (res) => {
        try {
            const rawUrl = res.url();
            const parsed = new URL(rawUrl);
            if (!parsed.hostname.endsWith('mojabramka.pl')) return;

            const type = res.request().resourceType();
            if (!['fetch', 'xhr', 'document', 'other'].includes(type) && !parsed.pathname.endsWith('.php')) return;
            if (!initialPageLoaded && (rawUrl === 'https://mojabramka.pl/' || rawUrl === 'https://www.mojabramka.pl/')) {
                initialPageLoaded = true;
                return;
            }

            const status = res.status();
            const location = res.headers()['location'] || '';
            let snippet = '';
            if (['fetch', 'xhr'].includes(type) || parsed.pathname.includes('api')) {
                const text = await res.text().catch(() => '');
                if (parsed.pathname.includes('api.php') && rawUrl.includes('akcja=sprawdz')) {
                    try {
                        const data = JSON.parse(text);
                        if (data && data.ok === true && Number(data.brakuje) === 0) {
                            serverTaskDone = true;
                        }
                    } catch (_) {
                        // Ignoruj niepoprawny JSON
                    }
                }
                snippet = text.replace(/\s+/g, ' ').trim().slice(0, 400);
            }
            console.log(
                `[NET] ${status} (${type}) ${rawUrl}${location ? ' [Location: ' + location + ']' : ''}${snippet ? ' -> ' + snippet : ''}`
            );
        } catch (_) {
            // Ignoruj niepoprawne URL lub zamknięte strony
        }
    });

    const trackedPages = [];
    const trackPage = (p, label) => {
        const existing = trackedPages.find((item) => item.page === p);
        if (existing) {
            if (label) existing.label = label;
            return;
        }
        trackedPages.push({ page: p, label, video: p.video() });
    };

    context.on('page', (newP) => {
        trackPage(newP, `dodatkowa-${trackedPages.length + 1}`);
    });

    const page = await context.newPage();
    trackPage(page, 'glowna');
    page.setDefaultTimeout(15000);

    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    const targetUrl = 'https://mojabramka.pl/';
    const screenshotPath = path.resolve(__dirname, 'index2.png');
    let adPage = null;

    try {
        console.log(`[Runner] Wchodzę na stronę: ${targetUrl}`);
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });

        await sleep(DELAY);
        await dismissAdsAndConsent(page, true);
        await logPageTaskScripts(page, 'glowna');

        // 2. Wpisanie wiadomości
        const msgInput = await waitForReady(page, '#wiadomosc', 15000, true);
        await msgInput.fill(messageText);
        console.log('[Runner] Wpisano treść wiadomości');
        await sleep(DELAY);

        // 3. Wpisanie odbiorcy
        console.log(`[Runner] Wpisuję numer odbiorcy (${phone.length} cyfr)...`);
        const recipientInput = await waitForReady(page, '#odbiorca', 15000, true);
        await recipientInput.fill(phone);
        console.log('[Runner] Wpisano numer odbiorcy');
        await sleep(DELAY);

        // 4. Wpisanie nadawcy
        const senderInput = await waitForReady(page, '#nadawca', 15000, true);
        await senderInput.fill(senderPhone);
        console.log(`[Runner] Wpisano numer nadawcy: ${senderPhone}`);
        await sleep(DELAY);

        // 5. Kliknięcie w przycisk wysłania
        const sendCodeBtn = await waitForReady(page, '#sendCode', 15000, true);
        await sendCodeBtn.click();
        console.log('[Runner] Kliknięto przycisk #sendCode');
        await sleep(DELAY);

        // 6. Oczekiwanie na okno zadań
        console.log('[Runner] Oczekiwanie na okno zadań...');
        await waitForReady(page, 'div.okno.okno--zadania, #zadania-rotacyjne, #zadania-lista', 15000, true);
        await sleep(DELAY);

        // 7. Znalezienie i kliknięcie przycisku "Obejrzyj reklamę" / "Oglądaj"
        console.log('[Runner] Szukanie przycisku "Obejrzyj reklamę"...');
        const watchBtn = await waitForReady(
            page,
            '#zadania-rotacyjne button:has-text("Obejrzyj reklamę"), #zadania-lista button:has-text("Obejrzyj reklamę"), button.zadanie:has-text("Obejrzyj reklamę"), button.zadanie:has-text("Oglądaj")',
            15000,
            true
        );

        const popupPromise = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
        await watchBtn.click();
        console.log('[Runner] Kliknięto przycisk "Obejrzyj reklamę"');

        const newPage = await popupPromise;
        adPage = newPage || page;
        if (newPage) {
            trackPage(newPage, 'reklama');
            await newPage.waitForLoadState('domcontentloaded').catch(() => {});
            console.log(`[Runner] Otwarto nową kartę zadania: ${newPage.url()}`);
        } else {
            await page.waitForLoadState('domcontentloaded').catch(() => {});
        }

        // 8. Przejście reklamy (Offerwall -> obejrzenie do końca lub pominięcie po 35 s -> zamknięcie -> #powrot)
        await handleAdVerificationPage(adPage, page, 120000, () => serverTaskDone);

        // 9. Powrót na kartę z formularzem, zamknięcie reklam i wymuszenie fokusu
        if (!page.isClosed()) {
            await dismissAdsAndConsent(page, true);
            await forceFocusOnMainPage(page);
            await sleep(500);
            await dismissAdsAndConsent(page, true);
        }

        console.log('[Runner] Oczekiwanie na odblokowanie i wysyłkę po powrocie...');
        let confirmed = false;
        let activePage = (!page.isClosed()) ? page : adPage;
        const confirmDeadline = Date.now() + 15000;

        while (Date.now() < confirmDeadline) {
            const candidatePages = [];
            if (!page.isClosed()) candidatePages.push(page);
            if (adPage && !adPage.isClosed() && adPage !== page) candidatePages.push(adPage);

            for (const candidate of candidatePages) {
                await dismissAdsAndConsent(candidate, candidate === page, { allowSkipRewarded: candidate === page });

                if (await submitOptionalRating(candidate)) {
                    confirmed = true;
                    activePage = candidate;
                    break;
                }

                const modalOpen = await candidate.locator('div.okno.okno--zadania').isVisible().catch(() => false);
                const bodyLower = await candidate.evaluate(() => (document.body?.innerText || '').toLowerCase()).catch(() => '');

                if (
                    bodyLower.includes('wiadomość została wysłana') ||
                    bodyLower.includes('sms został wysłany') ||
                    (candidate === page && !modalOpen && bodyLower.includes('dziękujemy'))
                ) {
                    confirmed = true;
                    activePage = candidate;
                    break;
                }
            }

            if (confirmed) break;
            await sleep(500);
        }

        if (!confirmed) {
            console.error('[Runner] Brak potwierdzenia wysyłki SMS po powrocie z reklamy.');
            await saveDiagnostics(activePage, screenshotPath);
            if (adPage && !adPage.isClosed() && adPage !== activePage) {
                await saveDiagnostics(adPage, path.resolve(__dirname, 'index2-ad.png'));
            }
            process.exitCode = 1;
            return;
        }

        console.log('[Runner] Końcowy URL:', activePage.url());
        console.log('[Runner] Skrypt zakończył działanie pomyślnie.');
    } catch (error) {
        console.error('Wystąpił błąd podczas działania skryptu:', error.message);
        const diagPage = (adPage && !adPage.isClosed()) ? adPage : page;
        await saveDiagnostics(diagPage, screenshotPath);
        process.exitCode = 1;
    } finally {
        try {
            await context.close();
            for (let i = 0; i < trackedPages.length; i++) {
                const item = trackedPages[i];
                if (!item.video) continue;
                const outFile = path.join(videosDir, `nagranie-${i + 1}-${item.label}.webm`);
                await item.video.saveAs(outFile).catch((e) => {
                    console.error(`[Runner] Nie udało się zapisać nagrania ${outFile}:`, e.message);
                });
                if (fs.existsSync(outFile)) {
                    console.log(`[Runner] Zapisano nagranie wideo: ${outFile}`);
                }
            }
            fs.rmSync(rawVideosDir, { recursive: true, force: true });
        } catch (vidErr) {
            console.error('[Runner] Błąd podczas zapisywania nagrań:', vidErr.message);
        }

        await browser.close().catch(() => {});
    }
})();