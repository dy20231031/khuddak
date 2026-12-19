import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch, sentinel

from worker import cpu_sessions, inference_threads


class RuntimeTests(unittest.TestCase):
    def test_thread_budget_respects_process_limit_and_cap(self):
        for cpus, expected in ((None, 1), (1, 1), (2, 1), (3, 2), (4, 3), (8, 3),
                               (12, 4), (18, 6), (64, 6)):
            with self.subTest(cpus=cpus), patch.object(os, 'process_cpu_count', return_value=cpus, create=True):
                self.assertEqual(inference_threads(), expected)

    def test_idle_stages_release_cpu_and_use_only_local_models(self):
        from omegaconf import OmegaConf

        tasks = ('Det', 'Cls', 'Rec')
        ocr = SimpleNamespace(cfg=OmegaConf.create({task: {} for task in tasks}))
        paths = {f'{task}.model_path': f'local/{task}.onnx' for task in tasks}
        sessions = [sentinel.det, sentinel.cls, sentinel.rec]
        with patch('worker.inference_threads', return_value=4), \
                patch('onnxruntime.InferenceSession', side_effect=sessions) as create:
            cpu_sessions(ocr, paths)

        self.assertEqual(create.call_count, 3)
        for task, session, call in zip(tasks, sessions, create.call_args_list):
            self.assertIs(ocr.cfg[task].session, session)
            self.assertEqual(call.args, (paths[f'{task}.model_path'],))
            self.assertEqual(call.kwargs['providers'], ['CPUExecutionProvider'])
            options = call.kwargs['sess_options']
            self.assertEqual(options.intra_op_num_threads, 1 if task == 'Cls' else 4)
            self.assertEqual(options.inter_op_num_threads, 1)
            self.assertFalse(options.enable_cpu_mem_arena)
            self.assertEqual(options.get_session_config_entry('session.intra_op.allow_spinning'), '0')
            self.assertEqual(options.get_session_config_entry('session.dynamic_block_base'), '4')


if __name__ == '__main__':
    unittest.main()
