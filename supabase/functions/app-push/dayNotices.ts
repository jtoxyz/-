// 予約した人への「当日のお知らせ」の文面を作る純粋な関数(Deno でも node でも動くよう、読み込みはしない)。
// 時刻はすべて日本時間。通知に氏名・学籍番号は入れない(企画名・時刻・場所だけ)。
const MY_TICKETS_URL = 'https://xn--0kq264i.xn--v8jk7cufve.jp/my-tickets'; // 予約.がっけんぽ.jp

export type DayNoticeRow = {
  kind: string;
  event_title: string;
  slot_label: string | null;
  starts_at: string;
  ends_at: string | null;
  place: string | null;
};

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hhmm = (iso: string) => timeFormat.format(new Date(iso));

export function dayNoticeMessage(row: DayNoticeRow, defaultPlace: string): { title: string; body: string; url: string } {
  const place = row.place?.trim() || defaultPlace;
  const range = () => `${hhmm(row.starts_at)}〜${row.ends_at ? hhmm(row.ends_at) : ''}`;
  switch (row.kind) {
    case 'payment_visit_morning':
      return { title: '今日は支払いの受付日です', body: `${row.event_title} の支払いは ${range()} に ${place} で受け付けます`, url: MY_TICKETS_URL };
    case 'payment_visit_1h':
      return { title: 'まもなく支払いの受付時間です', body: `${row.event_title} の支払いは ${range()} に ${place} です`, url: MY_TICKETS_URL };
    case 'event_day_morning': {
      const name = row.slot_label ? `${row.event_title}(${row.slot_label})` : row.event_title;
      return { title: '今日は開催日です', body: `${name} は ${hhmm(row.starts_at)} からです`, url: MY_TICKETS_URL };
    }
    default:
      throw new Error(`知らないお知らせの種類です: ${row.kind}`);
  }
}
