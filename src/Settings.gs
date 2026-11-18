/* ============================================================================
 * SETTINGS                                   Example Hotel
 *
 * This is the only file you should need to edit. Updates to the automation
 * replace the other two files (Automation.gs and Brand.gs) and leave this
 * one alone, so your folder, dates and cutoff are kept.
 * ========================================================================== */

var CONFIG = {
  // 'LIVE' emails the guest. 'TEST' sends every email to testEmail instead.
  mode: 'TEST',
  testEmail: '',                       // blank = the Google account that runs the script
  ownerEmail: '',                      // who gets alerts. blank = the Google account that runs the script

  // Where invoice PDFs and tickets are saved: the code after /folders/ in the folder's address.
  driveFolderId: 'YOUR_DRIVE_FOLDER_ID',

  // Guests can edit their own order through the button in the invoice email until this date.
  changeCutoff: '',                    // 'YYYY-MM-DD', for example '2027-03-01'. '' = never hold
  cutoffText: '',                      // how the date reads in the email, for example 'March 1st, 2027'

  eventName: 'Expo 2027',              // email subjects, file names, invoice, tickets
  eventLongName: 'Expo Week 2027',     // email headline
  dayDates: { Sunday: '3/14/27', Monday: '3/15/27', Tuesday: '3/16/27', Wednesday: '3/17/27',
              Thursday: '3/18/27', Friday: '3/19/27' },
  senderName: 'Example Hotel',
  replyTo: 'you@example.com',
  hotelAddress: '123 Example Street, New York, NY 10001',
  hotelPhone: '555-555-0100',

  responsesSheet: 'Form Responses',    // the tab Jotform writes to
  templateSheet: 'Invoice Template',
  editLinkBase: 'https://www.jotform.com/edit/',

  checkEveryMinutes: 5,                // 1, 5, 10, 15 or 30
  maxInvoicesPerRun: 5,                // invoices handled per check; the rest wait for the next check
  safetyLimit: 15,                     // more un-invoiced orders than this at once = pause and alert, send nothing
  keepInvoiceTabs: false,              // true keeps one tab per invoice
  waveTwoStartsAtHour: 11              // Kitchen Counts: deliveries from 11 AM on count as wave 2
};