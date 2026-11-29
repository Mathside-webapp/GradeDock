-- GradeDock True/False support. Back up the database first. Run before deploying the frontend.
begin;
alter table public.exams add column if not exists tf_items integer[] not null default '{}';
-- Preserve the existing allowed choices and extend them to T/F.
alter table public.exam_keys drop constraint if exists exam_keys_correct_answer_check;
alter table public.exam_keys add constraint exam_keys_correct_answer_check check (correct_answer in ('A','B','C','D','E','T','F'));
-- Result answers may be NULL for blank items; preserve that behavior.
alter table public.result_answers drop constraint if exists result_answers_student_answer_check;
alter table public.result_answers add constraint result_answers_student_answer_check check (student_answer is null or student_answer in ('A','B','C','D','E','T','F'));
alter table public.result_answers drop constraint if exists result_answers_correct_answer_check;
alter table public.result_answers add constraint result_answers_correct_answer_check check (correct_answer is null or correct_answer in ('A','B','C','D','E','T','F'));
commit;
-- Verify any additional custom CHECK constraints in your actual database before deployment.
