import { chromium } from 'playwright';

const phoneNumber = process.env.TIKTOK_PHONE;

if (!phoneNumber) {
  console.error('Błąd: Brak zmiennej środowiskowej TIKTOK_PHONE.');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 398 },
    locale: 'pl-PL',
  });

  const page = await context.newPage();

  try {
    // 1. Przejście na stronę główną TikTok (PL)
    await page.goto('https://www.tiktok.com/pl-PL/', { waitUntil: 'domcontentloaded' });

    // 2. Kliknięcie "Zarejestruj się"
    const signUpBtn = page
      .locator('xpath=//*[@id="loginModalContentContainer"]/div[3]/a/span')
      .or(page.getByText('Zarejestruj się', { exact: true }))
      .first();
    await signUpBtn.click();

    // 3. Kliknięcie "Użyj numeru telefonu"
    const usePhoneBtn = page
      .locator('xpath=//*[@id="loginContainer"]/div[2]/div/div/div[2]/div[1]/div[2]/div[2]/div')
      .or(page.getByText('Użyj numeru telefonu'))
      .first();
    await usePhoneBtn.click();

    // 4. Pole: Miesiąc -> Luty (odczekanie 3s przed wypełnieniem)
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

    // 5. Pole: Dzień -> 17 (odczekanie 3s przed wypełnieniem)
    await page.waitForTimeout(3000);
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/div[2]/div[2]/div[1]')
      .or(page.getByText('Dzień', { exact: true }))
      .first()
      .click();
    await page.locator('#Day-options-item-16').click();

    // 6. Pole: Rok -> 1989 (odczekanie 3s przed wypełnieniem)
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

    // 7. Pole: Numer telefonu (odczekanie 3s przed wypełnieniem)
    await page.waitForTimeout(3000);
    const phoneInput = page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[1]/div/div[2]/input')
      .or(page.getByPlaceholder('Numer telefonu'))
      .first();
    await phoneInput.click();
    await phoneInput.fill(phoneNumber);

    // 8. Kliknięcie "Wyślij kod"
    await page
      .locator('xpath=//*[@id="loginContainer"]/div[3]/div/form/div[3]/button/span')
      .or(page.getByText('Wyślij kod', { exact: true }))
      .first()
      .click();

    // Krótka pauza na przetworzenie żądania po kliknięciu
    await page.waitForTimeout(3000);
    console.log('Skrypt zakończył działanie pomyślnie.');
  } catch (error) {
    console.error('Wystąpił błąd podczas wykonywania kroków:', error);
    await page.screenshot({ path: 'error-screenshot.png', fullPage: true });
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();