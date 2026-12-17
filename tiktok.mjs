import { chromium } from 'playwright';

const phoneNumber = process.env.TIKTOK_PHONE;

if (!phoneNumber) {
  console.error('Błąd: Brak zmiennej środowiskowej TIKTOK_PHONE.');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 }, // większa wysokość, żeby wszystko było widać na screenie
    locale: 'pl-PL',
  });

  const page = await context.newPage();

  // Logowanie statusu odpowiedzi API TikToka przy wysyłaniu kodu
  page.on('response', (res) => {
    if (res.url().includes('send_code') || res.url().includes('passport')) {
      console.log('Odpowiedź API:', res.status(), res.url().split('?')[0]);
    }
  });

  try {
    await page.goto('https://www.tiktok.com/pl-PL/', { waitUntil: 'domcontentloaded' });

    // Zarejestruj się
    await page
      .locator('xpath=//*[@id="loginModalContentContainer"]/div[3]/a/span')
      .or(page.getByText('Zarejestruj się', { exact: true }))
      .first()
      .click();

    // Użyj numeru telefonu
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[2]/div/div/div[2]/div[1]/div[2]/div[2]/div')
      .or(page.getByText('Użyj numeru telefonu'))
      .first()
      .click();

    // Miesiąc -> Luty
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

    // Dzień -> 17
    await page.waitForTimeout(3000);
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[2]/div[1]')
      .or(page.getByText('Dzień', { exact: true }))
      .first()
      .click();
    await page.locator('#Day-options-item-16').click();

    // Rok -> 1989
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

    // Numer telefonu (oczyszczenie ze spacji, myślników i ewentualnego +48)
    await page.waitForTimeout(3000);
    const cleanPhone = phoneNumber
      .replace(/[\s-]/g, '')
      .replace(/^\+?48(?=\d{9}$)/, '');

    const phoneInput = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[2]/input')
      .or(page.getByPlaceholder('Numer telefonu'))
      .first();
    await phoneInput.click();
    await phoneInput.fill(cleanPhone);

    // Kliknięcie całego <button> zamiast <span> (sprawdzi, czy przycisk nie jest zablokowany)
    const sendCodeBtn = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[3]/button')
      .or(page.getByRole('button', { name: 'Wyślij kod' }))
      .first();

    const isDisabled = await sendCodeBtn.isDisabled();
    console.log('Czy przycisk "Wyślij kod" jest zablokowany?', isDisabled);

    await sendCodeBtn.click({ timeout: 10000 });

    // Odczekaj 5s, żeby zobaczyć reakcję strony (CAPTCHA / komunikat)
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
