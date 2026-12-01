-- Additive production upgrade. Existing records and ownership policies remain intact.
begin;
alter table public.exams add column if not exists tf_items integer[] not null default '{}';
alter table public.exams add column if not exists id_items integer[] not null default '{}';
alter table public.exams add column if not exists sheet_layout jsonb;
alter table public.result_answers add column if not exists crop text;
alter table public.exam_keys drop constraint if exists exam_keys_correct_answer_check;
alter table public.exam_keys add constraint exam_keys_correct_answer_check check (char_length(btrim(correct_answer)) between 1 and 500);
alter table public.result_answers drop constraint if exists result_answers_student_answer_check;
alter table public.result_answers add constraint result_answers_student_answer_check check (student_answer is null or char_length(student_answer) <= 500);
alter table public.result_answers drop constraint if exists result_answers_correct_answer_check;
alter table public.result_answers add constraint result_answers_correct_answer_check check (correct_answer is null or char_length(correct_answer) <= 500);
alter table public.result_answers add constraint result_answers_crop_check check (crop is null or (char_length(crop) <= 2000000 and crop ~ '^data:image/png;base64,[A-Za-z0-9+/=]+$'));
notify pgrst, 'reload schema';
commit;
