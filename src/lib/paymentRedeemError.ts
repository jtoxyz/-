/**
 * 支払いQRの確定（redeem_payment_qr）で、DB が「大学のアカウントではない」と断ったときの文言。
 * supabase/migrations/20261128000100_app_login_and_review_account.sql の redeem_payment_qr と同じにする。
 */
export const UNIVERSITY_ACCOUNT_REFUSAL = '大学メールアカウントを確認できません。';

/**
 * 「大学のアカウントではない」という断りか。これのときだけ、ログアウトして大学のアカウントでログインし直してもらう。
 * ほかの理由（支払い待ちの予約がない・QRの期限切れなど）ではログアウトさせない
 * （アプリの審査用のアカウントが、本当の理由の代わりにログアウトさせられないように）。
 */
export function isUniversityAccountRefusal(error: { message?: string | null } | null | undefined): boolean {
  return String(error?.message ?? '').trim() === UNIVERSITY_ACCOUNT_REFUSAL;
}
