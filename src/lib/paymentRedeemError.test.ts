import test from 'node:test'
import assert from 'node:assert/strict'
import { UNIVERSITY_ACCOUNT_REFUSAL, isUniversityAccountRefusal } from './paymentRedeemError.ts'

test('DB が「大学のアカウントではない」と断ったときだけ true', () => {
  assert.equal(UNIVERSITY_ACCOUNT_REFUSAL, '大学メールアカウントを確認できません。')
  assert.equal(isUniversityAccountRefusal({ message: '大学メールアカウントを確認できません。' }), true)
  assert.equal(isUniversityAccountRefusal({ message: ' 大学メールアカウントを確認できません。\n' }), true)
})

test('ほかの理由(予約がない・QRの期限切れなど)やエラーなしでは false', () => {
  assert.equal(isUniversityAccountRefusal({ message: '支払い待ちの予約が見つかりません。' }), false)
  assert.equal(
    isUniversityAccountRefusal({ message: 'このQRコードは使用済み、無効、または期限切れです。画面に表示されている新しいQRコードを読み取ってください。' }),
    false,
  )
  assert.equal(isUniversityAccountRefusal({ message: '' }), false)
  assert.equal(isUniversityAccountRefusal(null), false)
  assert.equal(isUniversityAccountRefusal(undefined), false)
})
