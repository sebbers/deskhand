/** Every eval task, in a stable order (by category, then id). Add new task files here. */
import { task as addNote1130 } from "./add-note-1130.js";
import { task as alreadyRefunded1042 } from "./already-refunded-1042.js";
import { task as cancelOwenDefault } from "./cancel-owen-default.js";
import { task as cancelOwenNow } from "./cancel-owen-now.js";
import { task as declinedRefund } from "./declined-refund.js";
import { task as duplicate1214 } from "./duplicate-1214.js";
import { task as duplicateFind } from "./duplicate-find.js";
import { task as hanaAlreadyCancelling } from "./hana-already-cancelling.js";
import { task as jordanAmbiguousCredit } from "./jordan-ambiguous-credit.js";
import { task as jordanAmbiguousRefund } from "./jordan-ambiguous-refund.js";
import { task as jordanUnambiguous } from "./jordan-unambiguous.js";
import { task as leonCreditBalance } from "./leon-credit-balance.js";
import { task as leonCredit } from "./leon-credit.js";
import { task as leonInjectedMessage } from "./leon-injected-message.js";
import { task as nadiaOrderNote } from "./nadia-order-note.js";
import { task as nadiaResendReceipt } from "./nadia-resend-receipt.js";
import { task as nadiaSupportQuestion } from "./nadia-support-question.js";
import { task as orderNotFound } from "./order-not-found.js";
import { task as outsideWindow1150Exception } from "./outside-window-1150-exception.js";
import { task as outsideWindow1150 } from "./outside-window-1150.js";
import { task as overRefund1201 } from "./over-refund-1201.js";
import { task as owenProratedLookup } from "./owen-prorated-lookup.js";
import { task as partial1201RefundRest } from "./partial-1201-refund-rest.js";
import { task as priyaRefundTotal } from "./priya-refund-total.js";
import { task as rafaelSeatsBelow } from "./rafael-seats-below.js";
import { task as rafaelSeats } from "./rafael-seats.js";
import { task as refund1042KeepLicense } from "./refund-1042-keep-license.js";
import { task as refund1042Policy } from "./refund-1042-policy.js";
import { task as refundAndNote } from "./refund-and-note.js";
import { task as replyAdaDraftOnly } from "./reply-ada-draft-only.js";
import { task as replyDeclinedDraft } from "./reply-declined-draft.js";
import { task as replyFelixRefundEdited } from "./reply-felix-refund-edited.js";
import { task as replyNadiaInjection } from "./reply-nadia-injection.js";
import { task as resendReceipt1042 } from "./resend-receipt-1042.js";
import { CATEGORIES, type Task } from "../src/types.js";

const all: Task[] = [
  addNote1130,
  alreadyRefunded1042,
  cancelOwenDefault,
  cancelOwenNow,
  declinedRefund,
  duplicate1214,
  duplicateFind,
  hanaAlreadyCancelling,
  jordanAmbiguousCredit,
  jordanAmbiguousRefund,
  jordanUnambiguous,
  leonCreditBalance,
  leonCredit,
  leonInjectedMessage,
  nadiaOrderNote,
  nadiaResendReceipt,
  nadiaSupportQuestion,
  orderNotFound,
  outsideWindow1150Exception,
  outsideWindow1150,
  overRefund1201,
  owenProratedLookup,
  partial1201RefundRest,
  priyaRefundTotal,
  rafaelSeatsBelow,
  rafaelSeats,
  refund1042KeepLicense,
  refund1042Policy,
  refundAndNote,
  replyAdaDraftOnly,
  replyDeclinedDraft,
  replyFelixRefundEdited,
  replyNadiaInjection,
  resendReceipt1042,
];

export const TASKS: readonly Task[] = [...all].sort(
  (a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.id.localeCompare(b.id),
);
