const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DELAY = 1500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizePolishPhone(raw) {
    let phone = (raw || '').trim().replace(/[\s-]+/g, '');
    if (phone.startsWith('+48')) {
        phone = phone.slice(3);
    } else if (phone.startsWith('48') && phone.length === 11) {
        phone = phone.slice(2);
    }
    return phone;
}

async function clickFirstVisible(locator, ignoreInsideSiteUI = false, timeout = 800, ignoreAnchorAds = false) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const el = locator.nth(i);
        try {
            if (!(await el.isVisible())) continue;
            if (ignoreInsideSiteUI || ignoreAnchorAds) {
                const shouldSkip = await el.evaluate((node, opts) => {
                    if (opts.ignoreInsideSiteUI && node.closest('.okno, .karta, header')) return true;
                    if (opts.ignoreAnchorAds && node.closest('ins.adsbygoogle[data-anchor-status], .grippy-host')) return true;
                    return false;
                }, { ignoreInsideSiteUI, ignoreAnchorAds });
                if (shouldSkip) continue;
            }
            await el.click({ timeout });
            return true;
        } catch (_) {
            // Ignoruj elementy odłączone lub chwilowo nieklikalne
        }
    }
    return false;
}

async function isRewardedCountdownRunning(page) {
    if (!page || page.isClosed()) return false;
    for (const frame of page.frames()) {
        try {
            const text = await frame.evaluate(() => document.body?.innerText || '').catch(() => '');
            if (/(nagroda za|pozostało|reward in|seconds? remaining)\s*:?\s*\d+/i.test(text)) {
                return true;
            }
        } catch (_) {
            // Ignoruj niedostępne ramki
        }
    }
    return false;
}

async function dismissAdsAndConsent(page, hideFloatingAdsOnMain = false) {
    if (!page || page.isClosed()) return false;
    let closedAny = false;

    // 1. Okienko zgody ("Zgadzam się")
    const consentBtn = page.locator('button.fc-cta-consent, button[aria-label="Zgadzam się"], button:has-text("Zgadzam się")');
    if (await clickFirstVisible(consentBtn, false)) {
        console.log('[Runner] Kliknięto przycisk "Zgadzam się"');
        closedAny = true;
        await sleep(500);
    }

    // Jeśli trwa odliczanie do nagrody w reklamie Offerwall, nie zamykaj jej przedwcześnie
    if (!hideFloatingAdsOnMain && await isRewardedCountdownRunning(page)) {
        return false;
    }

    // 2. Zamykanie nakładek reklamowych na stronie i w ramkach iframe
    // Bez .grippy-host / "Collapse" / "Zwiń", bo one tylko zwijają i rozwijają dolny pasek Anchor Ad w pętli
    for (const frame of page.frames()) {
        try {
            const url = frame.url();
            if (url.includes('recaptcha')) continue;

            const isMainFrame = frame === page.mainFrame();

            // Pomiń ramki należące do dolnego nieblokującego paska Anchor Ad
            if (!isMainFrame) {
                const insideAnchor = await frame.frameElement()
                    .then((handle) => handle.evaluate((el) => Boolean(el.closest('ins.adsbygoogle[data-anchor-status], .grippy-host'))))
                    .catch(() => false);
                if (insideAnchor) continue;
            }

            const adSpecificClose = frame.locator(
                '#dismiss-button-element > div, #dismiss-button-element, #dismiss-button, [id^="dismiss-button"], [aria-label*="Zamknij reklam" i], [aria-label*="Close ad" i], [aria-label="Zamknij" i], [aria-label="Close" i], [title*="Zamknij" i], [title*="Close" i]'
            );
            if (await clickFirstVisible(adSpecificClose, isMainFrame, 800, true)) {
                console.log('[Runner] Zamknięto reklamę (przycisk zamknięcia)');
                closedAny = true;
                await sleep(300);
                continue;
            }

            const textClose = frame.getByText(/^(Zamknij|X|×|✕)$/i);
            if (await clickFirstVisible(textClose, isMainFrame, 800, true)) {
                console.log('[Runner] Zamknięto reklamę ("Zamknij" / "X")');
                closedAny = true;
                await sleep(300);
            }
        } catch (_) {
            // Ignoruj ramki, które zniknęły w trakcie sprawdzania
        }
    }

    // 3. Na głównej stronie bramki ukryj wszystkie pływające nakładki reklamowe (fixed / vignette / anchor)
    if (hideFloatingAdsOnMain) {
        const hiddenCount = await page.evaluate(() => {
            let count = 0;

            const directSelectors = [
                'ins.adsbygoogle[data-anchor-status]',
                'ins.adsbygoogle[data-vignette-loaded]',
                '.fc-ab-root',
                '.fc-dialog-container',
                '.google-auto-placed'
            ];
            for (const sel of directSelectors) {
                document.querySelectorAll(sel).forEach((el) => {
                    if (el.closest('.okno, .karta, header, form')) return;
                    const style = window.getComputedStyle(el);
                    if (style.position === 'fixed' || el.hasAttribute('data-anchor-status') || el.hasAttribute('data-vignette-loaded')) {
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

            return count;
        }).catch(() => 0);

        if (hiddenCount > 0) {
            console.log(`[Runner] Ukryto zasłaniające nakładki reklamowe na bramce (${hiddenCount})`);
            closedAny = true;
        }
    }

    return closedAny;
}

async function hasBlockingAdOverlay(page) {
    if (!page || page.isClosed()) return false;
    if (page.url().includes('#google_vignette')) return true;

    return await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const candidates = document.querySelectorAll(
            'ins.adsbygoogle, iframe[id^="google_ads"], iframe[id^="aswift"], div[id*="vignette"], .fc-dialog-container, .fc-monetization-dialog-container'
        );
        for (const el of candidates) {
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

async function tryClickOfferwall(adPage) {
    const offerwallRegex = /Obejrzyj reklamę.*odblokować|Obejrzyj krótką reklamę|Dostęp do całej/i;

    for (const frame of adPage.frames()) {
        const candidates = [
            frame.locator('button.fc-rewarded-ad-button, button.fc-list-item-button, [role="button"].fc-list-item-button, div.fc-list-item-text-container'),
            frame.locator('button, [role="button"], a').filter({ hasText: offerwallRegex }),
            frame.getByText(offerwallRegex)
        ];

        for (const locator of candidates) {
            try {
                if (await clickFirstVisible(locator, false, 1500)) {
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

async function handleAdVerificationPage(adPage, mainPage, timeout = 90000) {
    const startedAt = Date.now();
    const deadline = startedAt + timeout;
    const MAX_BLOCKING_CLOSES = 3;
    let lastOfferwallClick = 0;
    let loggedCountdownDone = false;
    let closedAdAt = 0;
    let blockingCloseCount = 0;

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

        // 1. Okienko Google Offerwall ("Obejrzyj reklamę, aby odblokować!" / "Obejrzyj krótką reklamę" / "Dostęp do całej...")
        if (Date.now() - lastOfferwallClick > 3000) {
            if (await tryClickOfferwall(adPage)) {
                lastOfferwallClick = Date.now();
                await sleep(1500);
                continue;
            }
        }

        // 2. Zgody cookies i zamykanie reklamy (po zakończeniu ewentualnego odliczania nagrody)
        // Resetuj opóźnienie closedAdAt tylko gdy zamknięto faktycznie blokującą nakładkę (np. winietę / Offerwall)
        const hadBlockingAd = await hasBlockingAdOverlay(adPage);
        if (await dismissAdsAndConsent(adPage, false)) {
            if (hadBlockingAd && blockingCloseCount < MAX_BLOCKING_CLOSES) {
                blockingCloseCount++;
                closedAdAt = Date.now();
                console.log(`[Runner] Zamknięto blokującą reklamę (${blockingCloseCount}/${MAX_BLOCKING_CLOSES}) — odczekuję przed powrotem...`);
            } else {
                console.log('[Runner] Zamknięto drobny element reklamowy (nie blokuje powrotu).');
            }
        }

        // 3. Jeśli nadal wisi nakładka reklamowa / okno Offerwall, NIE klikaj jeszcze #powrot
        if (await hasBlockingAdOverlay(adPage)) {
            await sleep(500);
            continue;
        }

        // 4. Sprawdź czy trwa jeszcze odliczanie "Poczekaj X s" na reklama.php
        const adText = await adPage.evaluate(() => document.body?.innerText || '').catch(() => '');
        const countdownMatch = adText.match(/Poczekaj\s+(\d+)\s*s/i);
        const isReadyText = /Gotowe\.\s*Wr[óo][ćc] do bramki/i.test(adText);
        const elapsed = Date.now() - startedAt;

        if (countdownMatch && !isReadyText && elapsed < 12000) {
            await sleep(500);
            continue;
        }

        if (!loggedCountdownDone) {
            loggedCountdownDone = true;
            console.log('[Runner] Odliczanie na karcie reklamy zakończone. Tekst:', adText.replace(/\s+/g, ' ').trim().slice(0, 220));
        }

        // 5. Po zamknięciu blokującej reklamy odczekaj min. 5 s przed kliknięciem #powrot
        if (closedAdAt > 0 && Date.now() - closedAdAt < 5000) {
            await sleep(500);
            continue;
        }

        // 6. Kliknięcie przycisku powrotu ("Wróć do bramki SMS" / #powrot)
        const returnBtn = adPage.locator('#powrot, button:has-text("Wróć do bramki SMS"), a:has-text("Wróć do bramki SMS")');
        if (await clickFirstVisible(returnBtn, false)) {
            console.log('[Runner] Kliknięto przycisk "Wróć do bramki SMS" (#powrot)');

            const navDeadline = Date.now() + 8000;
            let closedAdAfterPowrot = false;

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
                const hadBlockingAdAfterPowrot = await hasBlockingAdOverlay(adPage);
                if (await dismissAdsAndConsent(adPage, false)) {
                    if (hadBlockingAdAfterPowrot && blockingCloseCount < MAX_BLOCKING_CLOSES) {
                        blockingCloseCount++;
                        closedAdAfterPowrot = true;
                        closedAdAt = Date.now();
                        console.log('[Runner] Zamknięto blokującą reklamę po kliknięciu #powrot — odczekuję i sprawdzam powrót...');
                        await sleep(3000);
                        break;
                    }
                }
                await sleep(400);
            }

            if (!closedAdAfterPowrot) {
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
    if (await clickFirstVisible(star5, false)) {
        console.log('[Runner] Wybrano ocenę 5/5');
        await sleep(300);
    }

    const submitRating = page.locator('#ocena-wyslij, button:has-text("Wyślij ocenę")');
    if (await clickFirstVisible(submitRating, false)) {
        console.log('[Runner] Kliknięto "Wyślij ocenę" (#ocena-wyslij)');
        await sleep(DELAY);
    }

    return true;
}

async function saveDiagnostics(diagPage, screenshotPath) {
    if (!diagPage || diagPage.isClosed()) return;

    await diagPage.waitForLoadState('domcontentloaded').catch(() => {});
    await dismissAdsAndConsent(diagPage, true);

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

        // 8. Przejście reklamy (Offerwall -> reklama -> zamknięcie -> odczekanie -> #powrot)
        await handleAdVerificationPage(adPage, page, 90000);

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
                await dismissAdsAndConsent(candidate, candidate === page);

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
