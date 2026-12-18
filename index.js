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

async function clickFirstVisible(locator, ignoreInsideSiteUI = false, timeout = 1500) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const el = locator.nth(i);
        try {
            if (!(await el.isVisible())) continue;
            if (ignoreInsideSiteUI) {
                const isSiteUI = await el.evaluate((node) => Boolean(node.closest('.okno, .karta, header')));
                if (isSiteUI) continue;
            }
            await el.click({ timeout });
            return true;
        } catch (_) {
            // Ignoruj elementy odłączone lub chwilowo nieklikalne (np. podczas odliczania reklamy)
        }
    }
    return false;
}

async function dismissAdsAndConsent(page) {
    if (page.isClosed()) return false;
    let closedAny = false;

    // 1. Okienko zgody ("Zgadzam się")
    const consentBtn = page.locator('button.fc-cta-consent, button[aria-label="Zgadzam się"], button:has-text("Zgadzam się")');
    if (await clickFirstVisible(consentBtn, false)) {
        console.log('[Runner] Kliknięto przycisk "Zgadzam się"');
        closedAny = true;
        await sleep(500);
    }

    // 2. Reklamy z przyciskiem zamknięcia (na stronie głównej i w ramkach iframe)
    for (const frame of page.frames()) {
        try {
            const url = frame.url();
            if (url.includes('recaptcha')) continue;

            const isMainFrame = frame === page.mainFrame();

            const adSpecificClose = frame.locator(
                '#dismiss-button-element > div, #dismiss-button-element, #dismiss-button, [id^="dismiss-button"], [aria-label*="Zamknij reklam" i], [aria-label*="Close ad" i], [aria-label="Zamknij" i], [aria-label="Close" i]'
            );
            if (await clickFirstVisible(adSpecificClose, isMainFrame)) {
                console.log('[Runner] Zamknięto reklamę (przycisk zamknięcia)');
                closedAny = true;
                await sleep(300);
                continue;
            }

            const textClose = frame.locator('text=/^(Zamknij|X|×|✕)$/i');
            if (await clickFirstVisible(textClose, isMainFrame)) {
                console.log('[Runner] Zamknięto reklamę ("Zamknij" / "X")');
                closedAny = true;
                await sleep(300);
            }
        } catch (_) {
            // Ignoruj ramki, które zniknęły w trakcie sprawdzania
        }
    }

    return closedAny;
}

async function waitForReady(page, selector, timeout = 15000) {
    const deadline = Date.now() + timeout;
    const locator = page.locator(selector);

    while (Date.now() < deadline) {
        await dismissAdsAndConsent(page);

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

async function handleAdVerificationPage(adPage, timeout = 60000) {
    const deadline = Date.now() + timeout;
    let lastOfferwallClick = 0;

    console.log('[Runner] Oczekiwanie na przejście weryfikacji reklamowej...');

    while (Date.now() < deadline) {
        if (adPage.isClosed()) {
            console.log('[Runner] Karta z reklamą została zamknięta');
            return;
        }

        // Zgody cookies i zamykanie reklamy (w tym #dismiss-button-element w iframe doubleclick)
        await dismissAdsAndConsent(adPage);

        // Przycisk powrotu po zaliczeniu reklamy
        const returnBtn = adPage.locator('#powrot, button:has-text("Wróć do bramki SMS"), a:has-text("Wróć do bramki SMS")');
        if (await clickFirstVisible(returnBtn, false)) {
            console.log('[Runner] Kliknięto przycisk "Wróć do bramki SMS" (#powrot)');
            await adPage.waitForLoadState('domcontentloaded').catch(() => {});
            await sleep(DELAY);
            return;
        }

        // Okienko Google Offerwall ("Dostęp do całej...") uruchamiające reklamę z nagrodą
        if (Date.now() - lastOfferwallClick > 3000) {
            const offerwallBtn = adPage.locator(
                'button:has(div.fc-list-item-text-container), div.fc-list-item-text-container, button:has-text("Dostęp do całej")'
            );
            if (await clickFirstVisible(offerwallBtn, false)) {
                console.log('[Runner] Kliknięto opcję "Dostęp do całej..." (uruchomienie reklamy)');
                lastOfferwallClick = Date.now();
                await sleep(1000);
            }
        }

        await sleep(500);
    }

    throw new Error(`Przekroczono czas oczekiwania (${timeout} ms) na przycisk #powrot na stronie reklamy.`);
}

async function submitOptionalRating(page) {
    if (page.isClosed()) return;

    const ratingForm = page.locator('#ocena-forma');
    try {
        await ratingForm.waitFor({ state: 'visible', timeout: 8000 });
    } catch (_) {
        console.log('[Runner] Formularz oceny (#ocena-forma) nie pojawił się – pomijam.');
        return;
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
}

(async () => {
    console.log('[Runner] Uruchamianie skryptu mojabramka.pl...');

    // 1. Pobranie i walidacja numeru telefonu z sekretów
    const phone = normalizePolishPhone(process.env.TIKTOK_PHONE);
    if (!phone) {
        console.error('BŁĄD: BRAK NUMERU TELEFONU W SEKRETACH (TIKTOK_PHONE)!');
        process.exit(1);
    }

    const senderPhone = normalizePolishPhone(process.env.SENDER_PHONE || '600100200');
    const messageText = process.env.SMS_MESSAGE || 'mojabramka.pl';

    const browser = await chromium.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    });

    const context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        locale: 'pl-PL'
    });

    const page = await context.newPage();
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
        await dismissAdsAndConsent(page);

        // 2. Wpisanie wiadomości
        const msgInput = await waitForReady(page, '#wiadomosc');
        await msgInput.fill(messageText);
        console.log('[Runner] Wpisano treść wiadomości');
        await sleep(DELAY);

        // 3. Wpisanie odbiorcy
        console.log(`[Runner] Wpisuję numer odbiorcy (${phone.length} cyfr)...`);
        const recipientInput = await waitForReady(page, '#odbiorca');
        await recipientInput.fill(phone);
        console.log('[Runner] Wpisano numer odbiorcy');
        await sleep(DELAY);

        // 4. Wpisanie nadawcy
        const senderInput = await waitForReady(page, '#nadawca');
        await senderInput.fill(senderPhone);
        console.log(`[Runner] Wpisano numer nadawcy: ${senderPhone}`);
        await sleep(DELAY);

        // 5. Kliknięcie w przycisk wysłania
        const sendCodeBtn = await waitForReady(page, '#sendCode');
        await sendCodeBtn.click();
        console.log('[Runner] Kliknięto przycisk #sendCode');
        await sleep(DELAY);

        // 6. Oczekiwanie na okno zadań
        console.log('[Runner] Oczekiwanie na okno zadań...');
        await waitForReady(page, 'div.okno.okno--zadania, #zadania-rotacyjne, #zadania-lista');
        await sleep(DELAY);

        // 7. Znalezienie i kliknięcie przycisku "Obejrzyj reklamę" / "Oglądaj"
        console.log('[Runner] Szukanie przycisku "Obejrzyj reklamę"...');
        const watchBtn = await waitForReady(
            page,
            '#zadania-rotacyjne button:has-text("Obejrzyj reklamę"), #zadania-lista button:has-text("Obejrzyj reklamę"), button.zadanie:has-text("Obejrzyj reklamę"), button.zadanie:has-text("Oglądaj")'
        );

        // Obsługa zarówno nowej karty (popup), jak i przejścia w bieżącej karcie
        const popupPromise = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
        await watchBtn.click();
        console.log('[Runner] Kliknięto przycisk "Obejrzyj reklamę"');

        const newPage = await popupPromise;
        adPage = newPage || page;
        if (newPage) {
            await newPage.waitForLoadState('domcontentloaded').catch(() => {});
            console.log(`[Runner] Otwarto nową kartę zadania: ${newPage.url()}`);
        } else {
            await page.waitForLoadState('domcontentloaded').catch(() => {});
        }

        // 8. Przejście reklamy (Offerwall -> Reklama -> #powrot)
        await handleAdVerificationPage(adPage, 60000);

        // 9. Powrót na stronę główną i opcjonalna ocena (#ocena-forma)
        const activePage = (!adPage.isClosed() && adPage.url().includes('mojabramka.pl') && !adPage.url().includes('reklama.php'))
            ? adPage
            : page;

        await dismissAdsAndConsent(activePage);
        await submitOptionalRating(activePage);

        console.log('[Runner] Skrypt zakończył działanie pomyślnie.');
    } catch (error) {
        console.error('Wystąpił błąd podczas działania skryptu:', error.message);

        const diagPage = (adPage && !adPage.isClosed()) ? adPage : page;
        await diagPage.waitForLoadState('domcontentloaded').catch(() => {});
        const url = diagPage.url();
        const bodyText = await diagPage.evaluate(() => document.body?.innerText?.slice(0, 1200) || '').catch(() => '');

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

        process.exitCode = 1;
    } finally {
        await browser.close().catch(() => {});
    }
})();
