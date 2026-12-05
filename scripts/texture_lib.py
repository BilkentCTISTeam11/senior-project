import numpy as np


def M_of(yaw, tx, tz, piv):
    c, s = np.cos(yaw), np.sin(yaw); M = np.eye(4); M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    T1 = np.eye(4); T1[[0, 2], 3] = -piv[[0, 2]]; T2 = np.eye(4); T2[[0, 2], 3] = piv[[0, 2]] + [tx, tz]
    return T2 @ M @ T1

