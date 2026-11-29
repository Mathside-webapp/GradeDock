# GradeDock True/False upgrade

Only multiple-choice and shaded True/False are included. No exam editor, identification or essay grading. In Create exam, set total items, choose A–D or A–E, and enter True/False ranges, e.g. 1-10. Leave blank for existing multiple-choice workflow. Use 1-40 for a 40-item all-T/F exam. Excel D6 carries the same range. Download fresh answer sheets for any new format.

## Deployment
1. Back up your database and check its existing CHECK constraints. Run `GRADEDOCK_TRUE_FALSE.sql` in the correct GradeDock Supabase project. Do not run on unrelated projects.
2. Merge the branch or replace the changed files together. Refresh the PWA when prompted.
3. Test actual printed T/F and mixed answer sheets on camera and upload before using for official grades. Review all uncertain marks. Verify T/F keys and results persist and Excel imports/exports correctly.

Existing multiple-choice layouts are unchanged. No cloud OCR or new API credentials needed.
