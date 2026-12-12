import { expect, type Page } from '@playwright/test';

// "Показать где" centres the actual cell in the viewer's usable area.
// Compute only the tap position. The step and its visibility are checked separately.
async function tapCentredCell(page: Page, mobile: boolean) {
  const box = (await page.locator('#scene-canvas').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height * (mobile ? 0.465 : 0.37);
  if (mobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

export async function buildLesson(page: Page, isMobile: boolean, onMistake?: () => Promise<void>) {
  await expect(page.locator('#campaign-learning')).toContainText('на этом устройстве');
  await page.getByRole('link', { name: 'Открыть 3D-завод' }).click();
  const lesson = page.locator('#tutorial');
  const activate = async (target: string) => {
    await expect(lesson).toBeInViewport({ ratio: 0.96 });
    await expect(lesson).toHaveAttribute('data-target', target);
    const button = page.getByTestId(target);
    await expect(button).toHaveClass(/lesson-target/);
    await expect(button).toBeInViewport({ ratio: 0.96 });
    await button.click();
  };
  const chooseCell = async () => {
    await expect(lesson).toHaveAttribute('data-target', 'scene');
    await expect(lesson).toBeInViewport({ ratio: 0.96 });
    await lesson.getByRole('button', { name: 'Показать где' }).click();
    await tapCentredCell(page, isMobile);
  };
  for (const type of ['generator', 'extractor', 'conveyor', 'processor']) {
    await activate(`tool-${type}`);
    await chooseCell();
    if (type === 'conveyor' && onMistake) {
      const rotate = page.getByTestId('tool-rotate');
      await rotate.click();
      await rotate.click();
      await expect(lesson).toContainText('заблокирован');
      await expect(lesson).toBeInViewport({ ratio: 0.96 });
      await onMistake();
      await activate('tool-rotate');
      await rotate.click();
    }
    await activate('tool-confirm');
    if (type === 'extractor') {
      // Wait for the acknowledged edit before reloading. A pending placement restores as a draft.
      await expect(lesson).toHaveAttribute('data-target', 'tool-conveyor');
      await page.reload();
    }
  }
  await activate('tool-cancel');
  await chooseCell();
  await activate('inspector-port');
  await expect(page.getByTestId('lesson-count')).toHaveText('2 / 2');
  await activate('lesson-map');
}
