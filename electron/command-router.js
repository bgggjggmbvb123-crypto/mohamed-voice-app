'use strict';
/* Deterministic intercept (Mohamed: «ساعات بطلب منها حاجه تقول ماشي و
   م بتعملها»): a clear device/screen command in his heard words routes
   straight to control_screen, bypassing model tool choice. The same
   regex is inlined in the server page caption handler. Songs/chat are
   excluded — direct tools / conversation handle those. */
const SCREEN_COMMAND = /(افتحي|افتح|روحي|دوسي|اضغطي|اكتبي في|ابحثي في|تحكمي|اشتغلي على الشاشة|اعملي تاسك|نفذي على الجهاز|افتحي النوتس واكتبي)/;
const EXCLUDE = /(أغنية|اغنيه|أغاني|اغاني|موسيقى|ازيك|عامل)/;
function isScreenCommand(text) {
  const s = String(text || '').trim();
  if (!s || EXCLUDE.test(s)) return false;
  return SCREEN_COMMAND.test(s);
}
module.exports = { isScreenCommand, SCREEN_COMMAND, EXCLUDE };
