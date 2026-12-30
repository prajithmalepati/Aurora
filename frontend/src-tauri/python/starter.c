/* Runs a Python program on Android: starter <Python's home> <program> [its options]. Nothing around it changes how
   Python starts: no variables, no folder of the user's. */
#include <Python.h>
#include <stdio.h>

static PyStatus arrange(PyConfig *config, int argc, char **argv) {
  PyStatus status = PyConfig_SetBytesString(config, &config->home, argv[1]);
  if (PyStatus_Exception(status)) return status;
  /* without it Python takes itself for a part of an app, and what it prints goes to the system's log */
  status = PyConfig_SetBytesString(config, &config->executable, argv[0]);
  if (PyStatus_Exception(status)) return status;
  status = PyConfig_SetBytesString(config, &config->run_filename, argv[2]);
  if (PyStatus_Exception(status)) return status;
  config->parse_argv = 0;
  status = PyConfig_SetBytesArgv(config, argc - 2, argv + 2);
  if (PyStatus_Exception(status)) return status;
  return Py_InitializeFromConfig(config);
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "ERROR: starter <home> <program> [options]\n");
    return 2;
  }
  PyConfig config;
  PyConfig_InitIsolatedConfig(&config);
  PyStatus status = arrange(&config, argc, argv);
  PyConfig_Clear(&config);
  if (PyStatus_Exception(status)) Py_ExitStatusException(status);
  return Py_RunMain();
}
