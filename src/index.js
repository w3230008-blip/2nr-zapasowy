import { launch } from '@cloudflare/playwright';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/favicon.ico') {
      return new Response(null, { status: 404 });
    }

    const phoneNumber = env.TIKTOK_PHONE;
    if (!phoneNumber) {
      return new Response('Brak sekretu TIKTOK_PHONE w ustawieniach Workera.', { status: 500 });
    }

    const browser = await launch(env.MYBROWSER);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'pl-PL',
    });
    const page = await context.newPage();

    try {
      // Zablokuj zewnętrzny skrypt banera cookies zanim strona go załaduje
      await page.route('**/*cookie-banner*', (route) => route.abort());

      await page.goto('https://www.tiktok.com/pl-PL/', { waitUntil: 'domcontentloaded' });

      // Ukryj baner CSS-em (zadziała nawet jeśli pojawi się z innego skryptu)
      await page.addStyleTag({
        content:
          'tiktok-cookie-banner, .tiktok-cookie-banner { display: none !important; pointer-events: none !important; }',
      });

      await page.waitForTimeout(1500);
      await page.evaluate(() => {
        document
          .querySelectorAll('tiktok-cookie-banner, .tiktok-cookie-banner')
          .forEach((el) => el.remove());
      });

      // 1. Zarejestruj się
      await page
        .locator('xpath=//*[@id="loginModalContentContainer"]/div[3]/a/span')
        .or(page.getByText('Zarejestruj się', { exact: true }))
        .first()
        .click({ timeout: 10000 });

      // 2. Użyj numeru telefonu
      await page
        .locator('xpath=//*[@id="loginContainer"]/div[2]/div/div/div[2]/div[1]/div[2]/div[2]/div')
        .or(page.getByText('Użyj numeru telefonu'))
        .first()
        .click({ timeout: 10000 });

      // 3. Miesiąc -> Luty (3s)
      await page.waitForTimeout(3000);
      await page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[1]/div[1]')
        .or(page.getByText('Miesiąc', { exact: true }))
        .first()
        .click();
      await page
        .locator('#Month-options-item-1')
        .or(page.getByText('Luty', { exact: true }))
        .first()
        .click();

      // 4. Dzień -> 17 (3s)
      await page.waitForTimeout(3000);
      await page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[2]/div[1]')
        .or(page.getByText('Dzień', { exact: true }))
        .first()
        .click();
      await page.locator('#Day-options-item-16').click();

      // 5. Rok -> 1989 (3s)
      await page.waitForTimeout(3000);
      await page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[3]/div[1]')
        .or(page.getByText('Rok', { exact: true }))
        .first()
        .click();
      await page
        .locator('#Year-options-item-36')
        .or(page.getByText('1989', { exact: true }))
        .first()
        .click();

      // 6. Kierunkowy kraju -> PL +48 (3s)
      await page.waitForTimeout(3000);
      const countryTrigger = page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[1]/div/span')
        .or(page.locator('#loginContainer form').getByText(/^[A-Z]{2}\s*\+\d+/))
        .first();

      const currentCode = await countryTrigger.innerText();
      if (!currentCode.includes('+48')) {
        await countryTrigger.click();
        const searchInput = page.locator('#login-phone-search');
        await searchInput.waitFor({ state: 'visible', timeout: 5000 });
        await searchInput.fill('pola');

        const polandOption = page
          .locator('#PL-48 > span')
          .or(page.locator('#PL-48'))
          .or(page.getByText('Poland +48', { exact: true }))
          .first();
        await polandOption.waitFor({ state: 'visible', timeout: 5000 });
        await polandOption.click();
      }

      // 7. Numer telefonu
      const cleanPhone = phoneNumber
        .replace(/[\s-]/g, '')
        .replace(/^\+?48(?=\d{9}$)/, '');

      const phoneInput = page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[2]/input')
        .or(page.getByPlaceholder('Numer telefonu'))
        .first();
      await phoneInput.click();
      await phoneInput.fill(cleanPhone);

      // 8. Wyślij kod
      const sendCodeBtn = page
        .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[3]/button')
        .or(page.getByRole('button', { name: 'Wyślij kod' }))
        .first();
      await sendCodeBtn.click({ timeout: 10000 });
      await page.waitForTimeout(5000);

      const img = await page.screenshot({ fullPage: true });
      return new Response(img, {
        headers: { 'Content-Type': 'image/png' },
      });
    } catch (error) {
      const errImg = await page.screenshot({ fullPage: true }).catch(() => null);
      if (errImg) {
        return new Response(errImg, {
          status: 500,
          headers: {
            'Content-Type': 'image/png',
            'X-Error': encodeURIComponent(error.message),
          },
        });
      }
      return new Response(`Błąd: ${error.message}`, { status: 500 });
    } finally {
      await browser.close();
    }
  },
};
