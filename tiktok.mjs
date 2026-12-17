import { chromium } from 'playwright';

const phoneNumber = process.env.TIKTOK_PHONE;

if (!phoneNumber) {
  console.error('Błąd: Brak zmiennej środowiskowej TIKTOK_PHONE.');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'pl-PL',
  });

  const page = await context.newPage();

  page.on('response', (res) => {
    if (res.url().includes('send_code') || res.url().includes('passport')) {
      console.log('Odpowiedź API:', res.status(), res.url().split('?')[0]);
    }
  });

  try {
    await page.goto('https://www.tiktok.com/pl-PL/', { waitUntil: 'domcontentloaded' });

    // 1. Zarejestruj się
    await page
      .locator('xpath=//*[@id="loginModalContentContainer"]/div[3]/a/span')
      .or(page.getByText('Zarejestruj się', { exact: true }))
      .first()
      .click();

    // 2. Użyj numeru telefonu
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[2]/div/div/div[2]/div[1]/div[2]/div[2]/div')
      .or(page.getByText('Użyj numeru telefonu'))
      .first()
      .click();

    // 3. Miesiąc -> Luty (odczekanie 3s)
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

    // 4. Dzień -> 17 (odczekanie 3s)
    await page.waitForTimeout(3000);
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[2]/div[1]')
      .or(page.getByText('Dzień', { exact: true }))
      .first()
      .click();
    await page.locator('#Day-options-item-16').click();

    // 5. Rok -> 1989 (odczekanie 3s)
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

    // 6. Kierunkowy kraju -> PL +48 oraz Numer telefonu (odczekanie 3s)
    await page.waitForTimeout(3000);

    const countrySelector = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[1]')
      .first();

    const currentCode = await countrySelector.innerText();
    console.log('Aktualny kierunkowy:', currentCode.replace(/\s+/g, ' ').trim());

    if (!currentCode.includes('+48')) {
      await countrySelector.click();
      await page.waitForTimeout(1000);

      // Jeśli lista krajów ma własne pole wyszukiwania wewnątrz modala, wpisz 48
      const countrySearch = page
        .locator('#loginContainer input:not([placeholder="Numer telefonu"])')
        .first();
      if (await countrySearch.isVisible().catch(() => false)) {
        await countrySearch.fill('48');
        await page.waitForTimeout(500);
      }

      const polandInModal = page
        .locator('#loginContainer')
        .getByText(/Pol(ska|and)|\+48/i)
        .first();

      if (await polandInModal.isVisible().catch(() => false)) {
        await polandInModal.scrollIntoViewIfNeeded();
        await polandInModal.click();
      } else {
        const polandGlobal = page
          .getByText('Polska', { exact: true })
          .or(page.getByText('Poland', { exact: true }))
          .or(page.getByText('+48', { exact: true }))
          .first();
        await polandGlobal.scrollIntoViewIfNeeded();
        await polandGlobal.click();
      }
    }

    const cleanPhone = phoneNumber
      .replace(/[\s-]/g, '')
      .replace(/^\+?48(?=\d{9}$)/, '');

    const phoneInput = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[2]/input')
      .or(page.getByPlaceholder('Numer telefonu'))
      .first();
    await phoneInput.click();
    await phoneInput.fill(cleanPhone);

    // 7. Kliknięcie "Wyślij kod"
    const sendCodeBtn = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[3]/button')
      .or(page.getByRole('button', { name: 'Wyślij kod' }))
      .first();

    await sendCodeBtn.click({ timeout: 10000 });
    await page.waitForTimeout(5000);
    console.log('Zakończono kroki.');
  } catch (error) {
    console.error('Wystąpił błąd:', error);
    process.exitCode = 1;
  } finally {
    await page.screenshot({ path: 'result-screenshot.png', fullPage: true });
    await browser.close();
  }
})();
